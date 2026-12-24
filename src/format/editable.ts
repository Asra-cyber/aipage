/**
 * 飞书文档的块结构和网页编辑器的内容互相转换。
 *
 * 编辑器用 ProseMirror，这里的 EditNode 就是它的 JSON 格式，节点的定义在 public/editor-schema.js，两边要一起改。
 * HTML 始终是保存的原文：保存时把编辑器里的内容写成 HTML，没有改过的段落按原来的源码写回去。
 */
import { ApiError } from '../errors.ts'
import { LANGUAGES } from './languages.ts'
import { BACKGROUND_NAMES, BLOCK_BACKGROUNDS, background, emojiChar, TEXT_COLOR_NAMES, textColor } from './names.ts'
import { parseSections, UNTITLED } from './parse.ts'
import { type AssetInfo, renderCloudDoc } from './render.ts'
import { readSource, setTitle } from './source.ts'
import { formatDate, isHeading, plainText } from './text.ts'
import type { BaseData, Block, BodyStyle, CloudDoc, FieldKind, FieldValue, Merge, SheetData, TextBody, TextElement, TextStyle } from './types.ts'
import { Type } from './types.ts'

export interface EditMark {
  type: string
  attrs?: Record<string, unknown>
}

export interface EditNode {
  type: string
  attrs?: Record<string, unknown>
  content?: EditNode[]
  marks?: EditMark[]
  text?: string
}

export interface EditOptions {
  timeZone: string
  palette: string
  asset: (ref: string) => AssetInfo | undefined
}

// ───────────────────────── 块 → 编辑器 ─────────────────────────

const LISTS: Record<number, [list: string, item: string]> = {
  [Type.Bullet]: ['bullet_list', 'list_item'],
  [Type.Ordered]: ['ordered_list', 'list_item'],
  [Type.Todo]: ['todo_list', 'todo_item'],
}
const CELL_ALIGNS = ['left', 'center', 'right']

const lookOf = (style: BodyStyle | undefined) => ({
  align: style?.align ?? 0,
  bg: style?.background_color ? Math.max(0, BLOCK_BACKGROUNDS.indexOf(style.background_color)) : 0,
})

/** 数据表格里的值写回输入时的样子 */
function fieldText(value: FieldValue, kind: FieldKind, timeZone: string): string {
  if (value === null || value === false) return ''
  if (value === true) return '✓'
  if (Array.isArray(value)) return value.join('、')
  if (typeof value === 'object') return value.text
  if (kind === 'progress') return `${Number((Number(value) * 100).toFixed(6))}%`
  if (kind === 'date') return dateText(Number(value), formatDate(Number(value), 'HH:mm', timeZone) === '00:00', timeZone)
  return String(value)
}

const dateText = (ms: number, wholeDay: boolean, timeZone: string) => formatDate(ms, wholeDay ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm', timeZone)

/** 把块转成编辑器的内容。不给 options 时不生成显示用的网页，只用来比较内容 */
export class EditReader {
  private readonly blocks: Map<string, Block>
  private readonly timeZone: string
  private readonly options: EditOptions | undefined

  constructor(blocks: Map<string, Block>, timeZone: string, options?: EditOptions) {
    this.blocks = blocks
    this.timeZone = timeZone
    this.options = options
  }

  /** 相邻的同类列表项合成一个列表，编号不连续时另起一个。firsts 用来取得每个节点的第一个块 */
  nodes(ids: string[], firsts: string[] = []): EditNode[] {
    const out: EditNode[] = []
    for (const id of ids) {
      const b = this.blocks.get(id)!
      const list = LISTS[b.block_type]
      if (!list) {
        firsts.push(id)
        out.push(this.node(b))
        continue
      }
      const last = out.at(-1)
      const start = b.block_type === Type.Ordered ? Number(b.text!.style?.sequence) : Number.NaN
      if (last?.type === list[0] && (Number.isNaN(start) || start === Number(last.attrs!.start) + last.content!.length)) last.content!.push(this.item(b, list[1]))
      else {
        firsts.push(id)
        out.push({ type: list[0], ...(b.block_type === Type.Ordered ? { attrs: { start: Number.isNaN(start) ? 1 : start } } : {}), content: [this.item(b, list[1])] })
      }
    }
    return out
  }

  private item(b: Block, type: string): EditNode {
    return {
      type,
      ...(type === 'todo_item' ? { attrs: { done: Boolean(b.text!.style?.done) } } : {}),
      content: [{ type: 'paragraph', attrs: { ...lookOf(b.text!.style), indent: false }, content: this.inline(b.text) }, ...this.nodes(b.children)],
    }
  }

  private node(b: Block): EditNode {
    if (b.local.raw) return { type: 'embed', attrs: { source: b.local.raw.html, view: this.view(b) } }
    const heading = isHeading(b.block_type)
    if (heading || b.block_type === Type.Text) {
      const style = b.text!.style
      const attrs = { ...lookOf(style), ...(heading ? { level: b.block_type - 2, id: b.local.anchor ?? '', seq: b.local.seq ?? '' } : {}) }
      const content = this.inline(b.text)
      if (b.children.length) {
        return {
          type: 'details', attrs: { open: style?.folded === false },
          content: [{ type: 'summary', attrs: { level: 0, id: '', seq: '', ...attrs }, content }, { type: 'nest', content: this.nodes(b.children) }],
        }
      }
      return heading ? { type: 'heading', attrs, content } : { type: 'paragraph', attrs: { ...attrs, indent: Boolean(style?.indentation_level) }, content }
    }
    const kids = () => this.nodes(b.children)
    switch (b.block_type) {
      case Type.Code:
        return this.code(b)
      case Type.QuoteContainer:
        return { type: 'blockquote', content: kids() }
      case Type.Callout: {
        const c = b.callout!
        return { type: 'callout', attrs: { emoji: emojiChar(c.emoji_id) ?? '💡', bg: c.background_color ?? 0, border: c.border_color ?? 0, color: c.text_color ?? 0 }, content: kids() }
      }
      case Type.Divider:
        return { type: 'divider' }
      case Type.Grid:
        return { type: 'grid', content: b.children.map((id) => this.blocks.get(id)!).map((c) => ({ type: 'column', attrs: { ratio: c.grid_column!.width_ratio }, content: this.nodes(c.children) })) }
      case Type.Table: {
        const p = b.table!.property
        const rows = Array.from({ length: p.row_size }, (_, r) => Array.from({ length: p.column_size }, (_, c) => ({
          head: (p.header_row && r === 0) || (p.header_column && c === 0),
          content: this.nodes(this.blocks.get(b.children[r * p.column_size + c]!)!.children),
        })))
        return tableNode('', rows, b.local.merges ?? [], p.column_width)
      }
      case Type.Sheet:
        return sheetNode(b.local.sheet!)
      case Type.Bitable:
        return baseNode(b.local.base!, this.timeZone)
      case Type.Image: {
        const { src = '', svg = '', width } = b.local
        return { type: 'image', attrs: { src, svg, width: width ?? 0, align: b.image!.align, caption: b.image!.caption?.content ?? '', view: this.view(b) } }
      }
    }
    return { type: 'embed', attrs: { source: embedSource(b), view: this.view(b) } }
  }

  private code(b: Block): EditNode {
    const text = plainText(b.text)
    return { type: 'code_block', attrs: { lang: LANGUAGES[b.text!.style?.language ?? 1]?.[0] ?? '纯文本', wrap: Boolean(b.text!.style?.wrap) }, ...(text ? { content: [{ type: 'text', text }] } : {}) }
  }

  /** 不能直接输入的内容，在编辑器里用和阅读时一样的网页显示 */
  private view(b: Block): string {
    if (!this.options) return ''
    if (b.local.raw) return renderCloudDoc({ blocks: this.blocks, roots: [b.block_id, ...b.local.raw.rest], cover: '', palette: this.options.palette }, this.options).html
    const blocks = new Map([[b.block_id, b]])
    return renderCloudDoc({ blocks, roots: [b.block_id], cover: '', palette: this.options.palette }, this.options).html
  }

  private inline(body: TextBody | undefined): EditNode[] {
    return (body?.elements ?? []).flatMap((e): EditNode[] => {
      if (e.text_run) {
        const style = e.text_run.text_element_style
        return e.text_run.content.split('\n').flatMap((text, i) => [
          ...(i ? [withMarks({ type: 'hard_break' }, style)] : []),
          ...(text ? [withMarks({ type: 'text', text }, style)] : []),
        ])
      }
      if (e.equation) return [withMarks({ type: 'equation', attrs: { tex: e.equation.content } }, e.equation.text_element_style)]
      const style = e.mention_user?.text_element_style ?? e.reminder?.text_element_style
      const bare = { ...e, ...(e.mention_user ? { mention_user: { ...e.mention_user, text_element_style: undefined } } : {}) }
      const view = this.view({ block_id: 'x', block_type: Type.Text, children: [], local: { line: 0 }, text: { elements: [bare] } })
      return [withMarks({ type: 'chip', attrs: { source: this.chipSource(e), view: view.replace(/^<p>|<\/p>$/g, '') } }, style)]
    })
  }

  private chipSource(e: TextElement): string {
    if (e.mention_user) return `<cite type="user" user-id="${quote(e.mention_user.user_id)}">${esc(e.mention_user.name)}</cite>`
    if (e.mention_doc) return `<cite type="doc" href="${quote(e.mention_doc.url)}">${esc(e.mention_doc.title)}</cite>`
    const { expire_time: ms, is_whole_day } = e.reminder!
    return ms % 60_000 ? `<time expire-time="${ms}"></time>` : `<time datetime="${dateText(ms, is_whole_day, this.timeZone)}"></time>`
  }
}

const withMarks = (node: EditNode, style: TextStyle | undefined): EditNode => {
  const marks = marksOf(style)
  return marks.length ? { ...node, marks } : node
}

function marksOf(style: TextStyle | undefined): EditMark[] {
  if (!style) return []
  const marks: EditMark[] = []
  if (style.link) marks.push({ type: 'link', attrs: { href: style.link.url } })
  if (style.source) marks.push({ type: 'source', attrs: { note: style.source } })
  if (style.text_color) marks.push({ type: 'color', attrs: { c: style.text_color } })
  if (style.background_color) marks.push({ type: 'highlight', attrs: { c: style.background_color } })
  if (style.bold) marks.push({ type: 'strong' })
  if (style.italic) marks.push({ type: 'em' })
  if (style.underline) marks.push({ type: 'underline' })
  if (style.strikethrough) marks.push({ type: 'strike' })
  if (style.inline_code) marks.push({ type: 'code' })
  return marks
}

interface CellData {
  head: boolean
  content: EditNode[]
  attrs?: Record<string, unknown>
}

function tableNode(kind: string, rows: CellData[][], merges: Merge[], widths: number[]): EditNode {
  const at = new Map<string, Merge | null>()
  for (const m of merges) {
    for (let r = m.row; r < m.row + m.rows; r++) for (let c = m.col; c < m.col + m.cols; c++) at.set(`${r},${c}`, null)
    at.set(`${m.row},${m.col}`, m)
  }
  return {
    type: 'table', attrs: { kind },
    content: rows.map((row, r) => ({
      type: 'table_row',
      content: row.flatMap((cell, c) => {
        const merge = at.get(`${r},${c}`)
        if (merge === null) return []
        const colspan = merge?.cols ?? 1
        const colwidth = widths.length ? Array.from({ length: colspan }, (_, i) => widths[c + i] ?? 80) : null
        return [{ type: cell.head ? 'table_header' : 'table_cell', attrs: { colspan, rowspan: merge?.rows ?? 1, colwidth, align: '', field: '', currency: '', ...cell.attrs }, content: cell.content }]
      }),
    })),
  }
}

const plainCell = (text: string, link?: string): EditNode[] => [
  { type: 'paragraph', attrs: { align: 0, bg: 0, indent: false }, content: text ? [{ type: 'text', text, ...(link ? { marks: [{ type: 'link', attrs: { href: link } }] } : {}) }] : [] },
]

const sheetNode = (data: SheetData): EditNode =>
  tableNode('sheet', data.rows.map((row, r) => row.map((cell) => ({
    head: r < data.headerRows,
    content: plainCell(cell.text, typeof cell.value === 'object' && cell.value.type === 'url' ? cell.value.link : undefined),
    attrs: { align: cell.align === undefined ? '' : CELL_ALIGNS[cell.align]! },
  }))), data.merges, data.widths)

const baseNode = (data: BaseData, timeZone: string): EditNode =>
  tableNode('base', [
    data.fields.map((f) => ({ head: true, content: plainCell(f.name), attrs: { field: f.kind, currency: f.currency ?? '' } })),
    ...data.records.map((record) => record.map((value, c) => ({
      head: false,
      content: plainCell(fieldText(value, data.fields[c]!.kind, timeZone), value && typeof value === 'object' && 'link' in value && value.link !== value.text ? value.link : undefined),
    }))),
  ], [], [])

function embedSource(b: Block): string {
  switch (b.block_type) {
    case Type.File:
      return `<file src="${quote(b.local.src!)}" name="${quote(b.file!.name)}"${b.file!.view_type === 2 ? ' view="preview"' : ''}></file>`
    case Type.Iframe:
      return `<iframe src="${quote(b.iframe!.component.url)}"></iframe>`
    case Type.ChatCard:
      return `<chat-card chat-id="${quote(b.chat_card!.chat_id)}"></chat-card>`
    case Type.Board: {
      const { syntax, code } = b.local.diagram!
      return `<whiteboard type="${syntax}">${syntax === 'svg' ? code : esc(code)}</whiteboard>`
    }
  }
  throw new Error(`编辑器不支持的块类型 ${b.block_type}`)
}

/** 编辑器打开文档时的内容。标题是第一个节点，还没有起名时留空 */
export function toEditable(doc: CloudDoc, options: EditOptions): EditNode {
  const title = doc.title === UNTITLED ? '' : doc.title
  const body = new EditReader(doc.blocks, options.timeZone, options).nodes(doc.roots)
  return {
    type: 'doc',
    content: [{ type: 'title', ...(title ? { content: [{ type: 'text', text: title }] } : {}) }, ...(body.length ? body : [{ type: 'paragraph', attrs: { align: 0, bg: 0, indent: false } }])],
  }
}

/** 每个顶层节点从源码的第几行开始，用来把问题定位到编辑器里 */
export function linesOf(doc: CloudDoc, timeZone: string): number[] {
  const firsts: string[] = []
  new EditReader(doc.blocks, timeZone).nodes(doc.roots, firsts)
  return firsts.map((id) => doc.blocks.get(id)!.local.line)
}

// ───────────────────────── 编辑器 → HTML ─────────────────────────

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;')
const quote = (text: string) => esc(text).replace(/"/g, '&quot;')

const str = (node: EditNode, name: string) => String(node.attrs?.[name] ?? '')
const num = (node: EditNode, name: string) => Number(node.attrs?.[name] ?? 0) || 0
const kidsOf = (node: EditNode): EditNode[] => node.content ?? []

const BACKGROUND_BY_ID = new Map(BACKGROUND_NAMES.map((name) => [background(name)!, name]))
const COLOR_BY_ID = new Map(TEXT_COLOR_NAMES.map((name) => [textColor(name)!, name]))
const attrText = (name: string, value: string | undefined) => (value ? ` ${name}="${quote(value)}"` : '')
const look = (node: EditNode) => attrText('align', ['', 'left', 'center', 'right'][num(node, 'align')]) + attrText('background-color', BACKGROUND_BY_ID.get(num(node, 'bg')))

const MARKS: Record<string, string> = { strong: 'strong', em: 'em', underline: 'u', strike: 'del', code: 'code' }
const MARK_ORDER = ['link', 'source', 'span', 'strong', 'em', 'underline', 'strike', 'code']

/** 一段文字外面要套的标签，从外到内 */
function tagsOf(marks: EditMark[] = []): { open: string; close: string }[] {
  const has = new Map(marks.map((m) => [m.type, m.attrs ?? {}]))
  const color = attrText('text-color', COLOR_BY_ID.get(Number(has.get('color')?.c))) + attrText('background-color', BACKGROUND_BY_ID.get(Number(has.get('highlight')?.c)))
  return MARK_ORDER.flatMap((type) => {
    if (type === 'span') return color ? [{ open: `<span${color}>`, close: '</span>' }] : []
    if (!has.has(type)) return []
    if (type === 'link') return [{ open: `<a href="${quote(String(has.get(type)!.href ?? ''))}">`, close: '</a>' }]
    if (type === 'source') return [{ open: `<span source="${quote(String(has.get(type)!.note ?? ''))}">`, close: '</span>' }]
    return [{ open: `<${MARKS[type]}>`, close: `</${MARKS[type]}>` }]
  })
}

/** 相邻的文字共用标签；连续的空格换成 &nbsp;，否则网页会把它们合成一个 */
function inlineHtml(nodes: EditNode[]): string {
  let out = ''
  let open: { open: string; close: string }[] = []
  let last = '\n'
  const close = (keep: number) => {
    while (open.length > keep) out += open.pop()!.close
  }
  for (const [i, node] of nodes.entries()) {
    // 换行本身没有样式时，跟着后面的文字，不把一段加粗断成两段
    const tags = tagsOf(node.type === 'hard_break' && !node.marks?.length ? nodes[i + 1]?.marks : node.marks)
    let same = 0
    while (same < open.length && open[same]!.open === tags[same]?.open) same++
    close(same)
    for (const tag of tags.slice(same)) {
      out += tag.open
      open.push(tag)
    }
    if (node.type === 'text') {
      let text = ''
      for (const char of (node.text ?? '').replace(/[\t\r\n\f]/g, ' ')) {
        text += char === ' ' && /[ \n]/.test(last) ? '\u00a0' : char
        last = char
      }
      out += esc(text)
      continue
    }
    last = node.type === 'hard_break' ? '\n' : 'x'
    if (node.type === 'hard_break') out += '<br>'
    else if (node.type === 'equation') out += `<latex>${esc(str(node, 'tex'))}</latex>`
    else if (node.type === 'chip') out += str(node, 'source')
    else throw unknown(node)
  }
  close(0)
  return out
}

const unknown = (node: EditNode) => new ApiError(400, 'INVALID_ARGUMENT', `无法识别的内容「${node.type}」`, '刷新页面后重试')

export const nodesHtml = (nodes: EditNode[]): string => nodes.map(nodeHtml).join('\n')

const isPlain = (node: EditNode | undefined) => node?.type === 'paragraph' && !num(node, 'align') && !num(node, 'bg') && !node.attrs?.indent
const isEmpty = (node: EditNode) => !kidsOf(node).length

function itemHtml(node: EditNode): string {
  const [first, ...rest] = kidsOf(node)
  const text = first ? inlineHtml(kidsOf(first)) : ''
  const inner = rest.length ? `\n${nodesHtml(rest)}\n` : ''
  // 自己没有文字时也要占一个位置，否则第一个子段落会被当成它的文字
  const blank = !first || kidsOf(first).every((n) => n.type === 'text' && !n.text?.trim())
  return `${blank && rest.length ? `<p>${text}</p>` : text}${inner}`
}

function nodeHtml(node: EditNode): string {
  const kids = kidsOf(node)
  const inner = () => nodesHtml(kids)
  switch (node.type) {
    case 'paragraph':
      return `<p${look(node)}${node.attrs?.indent ? ' indent' : ''}>${inlineHtml(kids)}</p>`
    case 'heading':
    case 'summary': {
      const level = Math.min(9, num(node, 'level'))
      return level ? `<h${level}${attrText('id', str(node, 'id'))}${attrText('seq', str(node, 'seq'))}${look(node)}>${inlineHtml(kids)}</h${level}>` : inlineHtml(kids)
    }
    case 'bullet_list':
      return `<ul>\n${kids.map((li) => `  <li${look(kidsOf(li)[0] ?? li)}>${itemHtml(li)}</li>`).join('\n')}\n</ul>`
    case 'ordered_list': {
      const start = num(node, 'start') || (node.attrs?.start === 0 ? 0 : 1)
      return `<ol${start === 1 ? '' : ` start="${start}"`}>\n${kids.map((li) => `  <li${look(kidsOf(li)[0] ?? li)}>${itemHtml(li)}</li>`).join('\n')}\n</ol>`
    }
    case 'todo_list':
      return kids.map((li) => `<checkbox${li.attrs?.done ? ' done="true"' : ''}${look(kidsOf(li)[0] ?? li)}>${itemHtml(li)}</checkbox>`).join('\n')
    case 'blockquote':
      return `<blockquote>\n${inner()}\n</blockquote>`
    case 'callout':
      return `<callout emoji="${quote(str(node, 'emoji') || '💡')}"${attrText('background-color', BACKGROUND_BY_ID.get(num(node, 'bg')))}${attrText('border-color', COLOR_BY_ID.get(num(node, 'border')))}${attrText('text-color', COLOR_BY_ID.get(num(node, 'color')))}>\n${inner()}\n</callout>`
    case 'details': {
      const [summary, nest] = kids
      return `<details${node.attrs?.open ? ' open' : ''}><summary>${summary ? nodeHtml(summary) : ''}</summary>\n${nest ? nodesHtml(kidsOf(nest)) : ''}\n</details>`
    }
    case 'grid': {
      // 删到只剩一栏时，内容直接放回正文
      if (kids.length < 2) return kids.map((c) => nodesHtml(kidsOf(c))).join('\n')
      return `<grid>\n${kids.map((c) => `<column width-ratio="${Math.max(1, num(c, 'ratio')) / 100}">\n${nodesHtml(kidsOf(c))}\n</column>`).join('\n')}\n</grid>`
    }
    case 'code_block': {
      const lang = str(node, 'lang')
      const text = kids.map((k) => k.text ?? '').join('')
      // 紧跟在标签后面的第一个换行会被忽略，所以多写一个
      return `<pre${lang === '纯文本' ? '' : attrText('lang', lang.toLowerCase())}${node.attrs?.wrap ? ' wrap' : ''}><code>${text.startsWith('\n') ? '\n' : ''}${esc(text)}</code></pre>`
    }
    case 'divider':
      return '<hr>'
    case 'image':
      return imageHtml(node)
    case 'embed':
      return str(node, 'source')
    case 'table':
      return tableHtml(node)
  }
  throw unknown(node)
}

function imageHtml(node: EditNode): string {
  const [svg, caption, width] = [str(node, 'svg'), str(node, 'caption').replace(/\s+/g, ' ').trim(), num(node, 'width')]
  const align = num(node, 'align') === 2 ? '' : ['', 'left', '', 'right'][num(node, 'align')]
  if (!svg) return `<img src="${quote(str(node, 'src'))}"${width ? ` width="${width}"` : ''}${attrText('caption', caption)}${attrText('align', align)}>`
  const body = resizeSvg(svg, width)
  return caption || align ? `<figure${attrText('align', align || 'center')}>${body}${caption ? `<figcaption>${esc(caption)}</figcaption>` : ''}</figure>` : body
}

/** 改 SVG 的显示宽度，高度按比例变化 */
export function resizeSvg(svg: string, width: number): string {
  const tag = svg.match(/^<svg(?:"[^"]*"|'[^']*'|[^'">])*>/i)?.[0]
  if (!tag) throw new ApiError(400, 'INVALID_ARGUMENT', 'SVG 图的内容不正确', '刷新页面后重试')
  const read = (name: string) => Number.parseFloat(tag.match(new RegExp(`\\s${name}=["']?([\\d.]+)(?:px)?["'\\s>]`, 'i'))?.[1] ?? '') || 0
  const [w, h] = [read('width'), read('height')]
  if (!width || Math.trunc(w) === width) return svg
  let next = tag.replace(/\swidth=(?:"[^"]*"|'[^']*'|[^\s>]+)/i, '').replace(/^<svg/i, `<svg width="${width}"`)
  if (w && h) {
    if (!/\sviewBox=/i.test(tag)) next = next.replace(/^<svg/i, `<svg viewBox="0 0 ${w} ${h}"`)
    next = next.replace(/\sheight=(?:"[^"]*"|'[^']*'|[^\s>]+)/i, ` height="${Math.round((h * width) / w)}"`)
  }
  return next + svg.slice(tag.length)
}

function tableHtml(node: EditNode): string {
  const kind = str(node, 'kind')
  const rows = kidsOf(node).map(kidsOf)
  // 每一列的宽度从覆盖它的单元格里取，合并过的单元格带着几列的宽度
  const widths: number[] = []
  const taken: boolean[][] = rows.map(() => [])
  rows.forEach((row, r) => {
    let c = 0
    for (const cell of row) {
      while (taken[r]![c]) c++
      const cols = num(cell, 'colspan') || 1
      for (let y = r; y < Math.min(rows.length, r + (num(cell, 'rowspan') || 1)); y++) for (let x = c; x < c + cols; x++) taken[y]![x] = true
      const own = cell.attrs?.colwidth
      if (Array.isArray(own)) own.forEach((w, i) => (widths[c + i] ||= Number(w) || 0))
      c += cols
    }
  })
  const cols = Math.max(0, ...taken.map((row) => row.length))
  const known = Array.from({ length: cols }, (_, c) => widths[c] || 0)
  const colgroup = known.some(Boolean) ? `  <colgroup>${known.map((w) => `<col width="${Math.round(w || 120)}">`).join('')}</colgroup>\n` : ''
  const cellHtml = (cell: EditNode) => {
    const tag = cell.type === 'table_header' ? 'th' : 'td'
    const span = ['colspan', 'rowspan'].map((name) => (num(cell, name) > 1 ? ` ${name}="${num(cell, name)}"` : '')).join('')
    const field = str(cell, 'field')
    const data = attrText('align', kind === 'sheet' ? str(cell, 'align') : '') + (kind === 'base' && tag === 'th' && field && field !== 'text' ? attrText('type', field) + attrText('currency', str(cell, 'currency')) : '')
    const content = kidsOf(cell)
    const [only] = content
    return `<${tag}${span}${data}>${content.length === 1 && isPlain(only) ? inlineHtml(kidsOf(only!)) : content.every((n) => isPlain(n) && isEmpty(n)) ? '' : nodesHtml(content)}</${tag}>`
  }
  return `<table${attrText('type', kind)}>\n${colgroup}${rows.map((row) => `  <tr>${row.map(cellHtml).join('')}</tr>`).join('\n')}\n</table>`
}

/** 复制或拆开标题会得到相同的 id，去掉多出来的。left 是每个 id 原来出现的次数，原文里就重复的不管 */
function dropRepeatedIds(nodes: EditNode[], left: Map<string, number>) {
  for (const node of nodes) {
    const id = str(node, 'id')
    if (id) {
      const rest = left.get(id) ?? 1
      if (!rest) node.attrs!.id = ''
      left.set(id, Math.max(0, rest - 1))
    }
    dropRepeatedIds(kidsOf(node), left)
  }
}

/**
 * 用编辑后的内容替换正文和标题，<head> 里的其他设置不变。
 * 每个顶层段落先和原来的比较，内容相同就用原来的源码，这样只有真正改过的地方会变。
 */
export function applyEditable(input: string, title: string, content: EditNode[], timeZone: string): string {
  const source = readSource(input)
  const { html, body } = source
  const place = body.sourceCodeLocation
  // 省略了 <body> 标签时，从第一个正文节点开始都算正文
  const start = place?.startTag?.endOffset ?? body.childNodes[0]?.sourceCodeLocation?.startOffset ?? html.length
  const finish = place?.startTag ? (place.endTag?.startOffset ?? html.length) : html.length
  const parsed = parseSections(source, timeZone)
  const reader = new EditReader(parsed.blocks, timeZone)
  const ids = new Map<string, number>()
  for (const { local: { anchor } } of parsed.blocks.values()) if (anchor) ids.set(anchor, (ids.get(anchor) ?? 0) + 1)
  dropRepeatedIds(content, ids)
  // 列表项可以分散在几个相邻的元素里，合起来才是编辑器里的一个列表
  const sections: { from: number; to: number; gap: number; roots: string[] }[] = []
  let end = start
  for (const { from, to, roots } of parsed.sections) {
    const previous = sections.at(-1)
    const [a, b] = [previous && parsed.blocks.get(previous.roots.at(-1)!), parsed.blocks.get(roots[0]!)!]
    if (previous && a && a.block_type === b.block_type && LISTS[b.block_type] && reader.nodes([a.block_id, b.block_id]).length === 1) {
      previous.to = to
      previous.roots.push(...roots)
    } else sections.push({ from, to, gap: end, roots: [...roots] })
    end = to
  }
  const name = title.replace(/\s+/g, ' ').trim() || UNTITLED
  const first = parsed.blocks.get(sections[0]?.roots[0] ?? '')
  // 正文开头和标题重复的 <h1> 不会显示，编辑器里也没有
  const hidden = first?.block_type === Type.Heading1 && !first.children.length && (!source.title || plainText(first.text).trim() === source.title)
  if (hidden) sections.shift()

  const known = new Map<string, { section: (typeof sections)[number]; html: string[] }[]>()
  for (const section of sections) {
    const own = reader.nodes(section.roots).map(nodeHtml)
    known.set(own[0]!, [...(known.get(own[0]!) ?? []), { section, html: own }])
  }
  const next = content.map(nodeHtml)
  const pieces: string[] = []
  const used: unknown[] = []
  for (let i = 0; i < next.length; ) {
    const options = known.get(next[i]!) ?? []
    const at = options.findIndex((o) => o.html.every((h, n) => h === next[i + n]))
    if (at < 0) {
      if (next[i]) pieces.push(`\n${next[i]}`)
      i++
      continue
    }
    const [{ section, html: own }] = options.splice(at, 1) as [(typeof options)[number]]
    const gap = html.slice(section.gap, section.from)
    pieces.push((section.gap < section.from && !gap.replace(/<!--[\s\S]*?-->/g, '').trim() ? gap : used.length ? '\n' : '') + html.slice(section.from, section.to))
    used.push(section)
    i += own.length
  }
  const renamed = name !== (source.title || (hidden ? plainText(first.text).trim() : '') || UNTITLED)
  const blank = !sections.length && content.length === 1 && isPlain(content[0]) && isEmpty(content[0]!)
  const same = blank || (pieces.length === sections.length && used.length === sections.length && used.every((s, i) => s === sections[i]))
  // 标题改了以后，开头原来和标题重复的 <h1> 会显示出来，所以这时要重写正文
  if (same && !(hidden && renamed)) return renamed ? setTitle(html, name) : input
  return setTitle(`${html.slice(0, start)}\n${pieces.join('').trim()}\n${html.slice(finish).replace(/^\s+/, '')}`, name)
}
