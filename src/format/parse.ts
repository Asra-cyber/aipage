import { serializeOuter } from 'parse5'
import { parseFeishuLink } from '../feishu/link.ts'
import { iframeType } from './embeds.ts'
import { background, BACKGROUND_NAMES, BLOCK_BACKGROUNDS, emojiId, languageId, TEXT_COLOR_NAMES, textColor } from './names.ts'
import { attr, childElements, descendants, type Element, innerSource, isBlank, isElement, isLocalRef, isText, fileNameOf, kids, lineOf, type Node, safeDecode, type Source, textContent } from './source.ts'
import { PALETTES, paletteOf } from './palettes.ts'
import { readBase, readGrid, readSheet } from './tables.ts'
import { parseTime, plainText, walk } from './text.ts'
import type { Block, BodyStyle, CloudDoc, Local, Problem, TextElement, TextStyle } from './types.ts'
import { Type } from './types.ts'

export const UNTITLED = '未命名文档'
/** 创建嵌套块接口单次最多 1000 个块；表格和分栏必须在一次请求里建完 */
export const MAX_REQUEST_BLOCKS = 1000
export const MAX_REQUEST_IMAGES = 20
const PAGE_WIDTH = 820

export const INLINE = new Set([
  'a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code', 'del', 'dfn', 'em', 'font', 'i', 'input', 'ins', 'kbd', 'label', 'latex', 'mark', 'q', 's',
  'samp', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr',
])
/** 只起分组作用的标签：保留里面的内容，自身的样式不生效 */
const CONTAINERS = new Set(['div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav', 'center', 'address', 'hgroup', 'figure', 'fieldset', 'form'])
const MEDIA = new Set(['file', 'video', 'audio', 'source', 'embed', 'object'])

const ALIGN: Record<string, number> = { left: 1, start: 1, center: 2, right: 3, end: 3 }
const SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:', 'lark:', 'feishu:'])
const DOC_TYPES: Record<string, number> = { doc: 1, docs: 1, sheets: 3, base: 8, bitable: 8, mindnotes: 11, file: 12, slides: 15, wiki: 16, docx: 22 }

const TEXTUAL: number[] = [Type.Text, ...Array.from({ length: 9 }, (_, i) => Type.Heading1 + i), Type.Bullet, Type.Ordered, Type.Todo]
const KIND: Record<number, string> = {
  [Type.Code]: '代码块', [Type.Bitable]: '多维表格', [Type.Callout]: '高亮块', [Type.ChatCard]: '群名片', [Type.Divider]: '分割线',
  [Type.File]: '附件', [Type.Grid]: '分栏', [Type.Iframe]: '内嵌网页', [Type.Image]: '图片', [Type.Sheet]: '电子表格',
  [Type.Table]: '表格', [Type.QuoteContainer]: '引用', [Type.Board]: '画板',
}
/** 飞书文档的嵌套限制。官方文档没有写全，引用和分栏的规则来自对真实接口的逐项测试 */
const FORBIDDEN: Record<number, { name: string; allows: (type: number) => boolean; hint: string }> = {
  [Type.TableCell]: {
    name: '单元格', allows: (t) => ![Type.Table, Type.Sheet, Type.Bitable].includes(t as never), hint: '移到表格外面',
  },
  [Type.GridColumn]: { name: '分栏', allows: (t) => ![Type.Grid, Type.Bitable].includes(t as never), hint: '移到分栏外面' },
  [Type.Callout]: {
    name: '高亮块', allows: (t) => TEXTUAL.includes(t) || t === Type.QuoteContainer, hint: '高亮块里只能放文字、标题、列表、待办和引用，把它移到高亮块后面',
  },
  [Type.QuoteContainer]: {
    name: '引用',
    allows: (t) => TEXTUAL.includes(t) || [Type.Code, Type.Image, Type.File, Type.Divider, Type.Grid, Type.Iframe].includes(t as never),
    hint: '引用里只能放文字、标题、列表、待办、代码、图片、附件和分栏，把它移到引用后面',
  },
}

const isImageRef = (src: string) => isLocalRef(src) || /^(?:https?:|data:image\/)/i.test(src)

/** 兼容飞书官方工具的 path="@./文件" 写法 */
const refOf = (el: Element): string | undefined => (attr(el, 'src') ?? attr(el, 'path')?.replace(/^@/, ''))?.trim() || undefined

const styleOf = (el: Element, property: string): string | undefined =>
  attr(el, 'style')?.match(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'i'))?.[1]?.trim()

const hasBlocks = (el: Element): boolean => childElements(el).some((c) => !INLINE.has(c.tagName) || hasBlocks(c))
const isInline = (node: Node): boolean =>
  !isElement(node) || (INLINE.has(node.tagName) && (node.tagName === 'latex' || !hasBlocks(node)))

/** 把符合飞书文档格式的 HTML 解析成飞书文档的块结构，同时列出不符合的地方 */
export function parseCloudDoc(source: Source, timeZone: string): CloudDoc {
  const parser = new Parser(source, timeZone)
  let roots = parser.flow(source.body.childNodes)
  const first = parser.blocks.get(roots[0] ?? '')
  let title = source.title
  if (first?.block_type === Type.Heading1 && !first.children.length) {
    const text = plainText(first.text).trim()
    if (!title || title === text) {
      if (title) parser.report('warning', first.local.line, '标题已经取自 <title>，去掉了正文开头重复的 <h1>')
      title = text
      roots = roots.slice(1)
      parser.blocks.delete(first.block_id)
    }
  }
  if (!title) parser.report('error', 1, '缺少标题', '在 <head> 里写 <title>文档标题</title>')
  if (source.cover && !isImageRef(source.cover)) parser.report('error', 1, `不支持的封面地址：${source.cover.slice(0, 60)}`)
  if (source.palette && paletteOf(source.palette).name !== source.palette) {
    parser.report('warning', 1, `没有配色「${source.palette}」，已使用${paletteOf('').label}`, `可用：${PALETTES.map((p) => p.name).join('、')}`)
  }
  parser.checkNesting(roots)
  parser.checkLinks()
  parser.problems.sort((a, b) => Number(b.level === 'error') - Number(a.level === 'error') || a.lines[0]! - b.lines[0]!)
  return { title: (title || UNTITLED).slice(0, 800), cover: source.cover, palette: paletteOf(source.palette).name, roots, blocks: parser.blocks, problems: parser.problems }
}

/** 正文里的一段：顶层的一个元素，或者连续的几个行内内容 */
export interface Section {
  /** 在源码里的位置 */
  from: number
  to: number
  roots: string[]
}

/** 把正文按顶层元素分段。在网页上编辑后保存时，没有改过的段落按原来的源码写回去 */
export function parseSections(source: Source, timeZone: string): { blocks: Map<string, Block>; sections: Section[] } {
  const parser = new Parser(source, timeZone)
  const sections: Section[] = []
  const add = (nodes: Node[]) => {
    const [first, last] = [nodes[0]?.sourceCodeLocation, nodes.at(-1)?.sourceCodeLocation]
    const roots = first && last ? parser.flow(nodes) : []
    if (roots.length) sections.push({ from: first!.startOffset, to: last!.endOffset, roots })
  }
  const visit = (nodes: Node[]) => {
    let run: Node[] = []
    for (const node of nodes) {
      if (node.nodeName === '#comment') continue
      if (isInline(node)) {
        run.push(node)
        continue
      }
      add(run)
      run = []
      const el = node as Element
      if (CONTAINERS.has(el.tagName) && el.tagName !== 'figure' && !el.attrs.length) visit(el.childNodes)
      else add([el])
    }
    add(run)
  }
  visit(source.body.childNodes)
  return { blocks: parser.blocks, sections }
}

class Parser {
  readonly blocks = new Map<string, Block>()
  readonly problems: Problem[] = []
  private readonly source: Source
  private readonly timeZone: string
  private count = 0
  private readonly links: { target: string; line: number }[] = []

  constructor(source: Source, timeZone: string) {
    this.source = source
    this.timeZone = timeZone
  }

  /** 相同的问题合并成一条，列出所有行号 */
  report(level: Problem['level'], line: number, message: string, hint?: string) {
    const same = this.problems.find((p) => p.message === message && p.level === level)
    if (same) {
      if (!same.lines.includes(line)) same.lines.push(line)
    } else {
      this.problems.push({ level, message, ...(hint ? { hint } : {}), lines: [line] })
    }
  }

  private add(type: number, line: number, data: Partial<Block> = {}, local: Partial<Local> = {}): string {
    const id = `b${++this.count}`
    this.blocks.set(id, { block_id: id, block_type: type, children: [], ...data, local: { line, ...local } })
    return id
  }

  private text(type: number, line: number, elements: TextElement[], style: BodyStyle = {}, children: string[] = []): string {
    return this.add(type, line, { text: { elements, style }, children })
  }

  private emptyText = (line: number) => this.text(Type.Text, line, [])

  // ───────────────────────── 块 ─────────────────────────

  /** 连续的行内内容合成一段，遇到块级标签就断开 */
  flow(nodes: Node[], style: BodyStyle = {}): string[] {
    const out: string[] = []
    let run: Node[] = []
    const flush = () => {
      const elements = this.inline(run)
      const line = run.map((n) => (isElement(n) ? lineOf(n) : (n.sourceCodeLocation?.startLine ?? 0))).find(Boolean) ?? 0
      run = []
      if (elements.length) out.push(this.text(Type.Text, line, elements, { ...style }))
    }
    for (const node of nodes) {
      if (node.nodeName === '#comment' || node.nodeName === '#documentType') continue
      if (isInline(node)) run.push(node)
      else {
        flush()
        out.push(...this.block(node as Element, style))
      }
    }
    flush()
    return out
  }

  private block(el: Element, style: BodyStyle): string[] {
    const tag = el.tagName
    const line = lineOf(el)
    if (/^h[1-9]$/.test(tag)) return [this.heading(el, style)]
    if (INLINE.has(tag)) return this.flow(el.childNodes, style)
    if (CONTAINERS.has(tag)) {
      if (tag === 'figure') return this.figure(el, style)
      if (attr(el, 'class') || attr(el, 'style')) {
        this.report('warning', line, `<${tag}> 只起分组作用，它的 class 和 style 不会生效`, '需要自己设计版面时，改用自由排版模式')
      }
      return this.flow(el.childNodes, { ...style, ...this.alignOf(el) })
    }
    switch (tag) {
      case 'p': {
        const own = { ...style, ...this.bodyStyle(el) }
        const ids = this.flow(el.childNodes, own)
        return ids.length ? ids : [this.text(Type.Text, line, [], own)]
      }
      case 'ul':
      case 'ol':
        return this.list(el)
      case 'li':
        return [this.item(el, Type.Bullet, {})]
      case 'checkbox':
        return [this.item(el, Type.Todo, { done: attr(el, 'done') === 'true' || attr(el, 'done') === '' || attr(el, 'checked') !== undefined })]
      case 'dl':
        return childElements(el).flatMap((c) => (c.tagName === 'dt' ? [this.text(Type.Text, lineOf(c), this.inline(kids(c), { bold: true }))] : this.flow(c.childNodes)))
      case 'blockquote':
        return [this.container(Type.QuoteContainer, el)]
      case 'details':
        return [this.details(el)]
      case 'callout':
        return [this.callout(el)]
      case 'grid':
        return this.grid(el)
      case 'column':
        this.report('error', line, '<column> 只能放在 <grid> 里')
        return this.flow(el.childNodes)
      case 'hr':
        return [this.add(Type.Divider, line)]
      case 'pre':
        return this.pre(el)
      case 'whiteboard':
        return this.whiteboard(el)
      case 'table': {
        const caption = childElements(el).find((c) => c.tagName === 'caption')
        const block = this.table(el)
        return [...this.captionText(caption && textContent(caption), line), block]
      }
      case 'img':
        return this.image(el, style.align)
      case 'svg':
        return [this.svg(el, style.align)]
      case 'picture':
        return this.flow(childElements(el).filter((c) => c.tagName === 'img'), style)
      case 'iframe':
        return this.iframe(el)
      case 'bookmark':
      case 'button': {
        // 接口不能创建按钮和书签卡片，保留文字和链接
        const url = attr(el, 'href') ?? attr(el, 'src') ?? ''
        const label = attr(el, 'name') || textContent(el).trim() || url
        if (!/^https?:/.test(url)) {
          this.report('error', line, `<${tag}> 不能转成飞书文档`, '改成 <a href="https://…">')
          return label ? [this.text(Type.Text, line, [{ text_run: { content: label } }])] : []
        }
        this.report('warning', line, `<${tag}> 已改为链接`)
        return [this.text(Type.Text, line, [{ text_run: { content: label, text_element_style: { link: { url } } } }])]
      }
      case 'chat_card':
      case 'chat-card': {
        const id = attr(el, 'chat-id') ?? ''
        if (!/^oc_\w+$/.test(id)) this.report('error', line, '<chat-card> 需要以 oc_ 开头的 chat-id')
        return [this.add(Type.ChatCard, line, { chat_card: { chat_id: id } })]
      }
      case 'script':
      case 'style':
      case 'link':
        this.report('warning', line, `飞书文档格式不支持 <${tag}>，已忽略`, '需要自定义样式或交互时，改用自由排版模式')
        return []
      case 'meta':
      case 'title':
      case 'template':
      case 'noscript':
        return []
    }
    if (MEDIA.has(tag)) return this.file(el)
    this.report('error', line, `飞书文档没有 <${tag}> 对应的内容`, UNSUPPORTED[tag] ?? '改用说明里列出的标签')
    return this.flow(el.childNodes, style)
  }

  private heading(el: Element, style: BodyStyle): string {
    const line = lineOf(el)
    if (hasBlocks(el)) this.report('error', line, '标题里只能放文字', '把图片等内容移到标题下面')
    const id = this.text(Number(el.tagName[1]) + 2, line, this.inline(kids(el)), { ...style, ...this.bodyStyle(el) })
    this.blocks.get(id)!.local.anchor = attr(el, 'id') || undefined
    if (attr(el, 'seq')) this.report('warning', line, '标题的自动编号无法通过接口设置，已忽略', '需要编号时，直接写在标题文字里')
    return id
  }

  private list(el: Element): string[] {
    const ordered = el.tagName === 'ol'
    const out: string[] = []
    let next = ordered ? (attr(el, 'start') ?? '1') : ''
    for (const node of kids(el)) {
      if (isBlank(node)) continue
      if (!isElement(node) || node.tagName !== 'li') {
        // 子列表直接写在 <ul> 里而不是 <li> 里，是常见的笔误
        const extra = isElement(node) && /^[uo]l$/.test(node.tagName) ? this.list(node) : this.flow([node])
        const parent = this.blocks.get(out.at(-1) ?? '')
        if (parent) parent.children.push(...extra)
        else out.push(...extra)
        continue
      }
      const sequence = [attr(node, 'value'), attr(node, 'seq')].find((v) => v && /^\d+$/.test(v)) ?? next
      out.push(this.item(node, ordered ? Type.Ordered : Type.Bullet, ordered ? { sequence } : {}))
      next = 'auto'
    }
    return out
  }

  private item(el: Element, type: number, style: BodyStyle): string {
    let nodes = kids(el)
    const box = checkboxOf(el)
    if (box) {
      type = Type.Todo
      style = { done: attr(box, 'checked') !== undefined }
    }
    const at = nodes.findIndex((n) => !isInline(n))
    let own = at < 0 ? nodes : nodes.slice(0, at)
    nodes = at < 0 ? [] : nodes.slice(at)
    let bold = false
    if (own.every((n) => isBlank(n) || n === box) && nodes[0] && isElement(nodes[0]) && /^(p|div|h[1-9]|label)$/.test(nodes[0].tagName) && !hasBlocksExceptBox(nodes[0])) {
      const first = nodes.shift() as Element
      own = kids(first)
      style = { ...style, ...this.alignOf(first) }
      bold = /^h/.test(first.tagName)
    }
    return this.text(type, lineOf(el), this.inline(own, bold ? { bold } : {}), { ...style, ...this.bodyStyle(el) }, this.flow(nodes))
  }

  private details(el: Element): string {
    const summary = childElements(el).find((c) => c.tagName === 'summary')
    const head = summary && childElements(summary).find((c) => /^h[1-9]$/.test(c.tagName))
    const id = head ? this.heading(head, {}) : this.text(Type.Text, lineOf(el), summary ? this.inline(kids(summary)) : [{ text_run: { content: '详情' } }])
    const block = this.blocks.get(id)!
    block.children = this.flow(kids(el).filter((n) => n !== summary))
    block.text!.style = { ...block.text!.style, folded: attr(el, 'open') === undefined }
    return id
  }

  /** 飞书文档的容器里至少要有一个子块 */
  private container(type: number, el: Element, data: Partial<Block> = {}): string {
    const children = this.flow(el.childNodes)
    return this.add(type, lineOf(el), { ...data, children: children.length ? children : [this.emptyText(lineOf(el))] })
  }

  private callout(el: Element): string {
    const line = lineOf(el)
    const emoji = attr(el, 'emoji')?.trim() || '💡'
    let id = emojiId(emoji)
    if (!id) {
      const near = EMOJI_FALLBACK[emoji.replace(/\uFE0F/g, '')] ?? 'bulb'
      this.report('warning', line, `飞书文档没有表情「${emoji}」，已换成相近的表情`)
      id = near
    }
    const pick = (name: string, of: (v: string) => number | undefined, options: string[]) => {
      const value = attr(el, name)
      const color = value === undefined ? undefined : of(value)
      if (value !== undefined && !color) this.report('warning', line, `没有颜色「${value}」，已忽略`, `可用：${options.join('、')}`)
      return color
    }
    const back = pick('background-color', background, BACKGROUND_NAMES)
    const border = pick('border-color', (v) => textColor(v.replace(/^(light|medium)-/, '')), TEXT_COLOR_NAMES)
    const color = pick('text-color', textColor, TEXT_COLOR_NAMES)
    return this.container(Type.Callout, el, {
      callout: {
        emoji_id: id,
        background_color: back ?? (border ? undefined : 5),
        ...(border ? { border_color: border } : {}),
        ...(color ? { text_color: color } : {}),
      },
    })
  }

  private grid(el: Element): string[] {
    const line = lineOf(el)
    const columns = childElements(el).filter((c) => c.tagName === 'column')
    if (kids(el).some((n) => !isBlank(n) && !columns.includes(n as Element))) this.report('error', line, '<grid> 里只能直接放 <column>')
    if (columns.length < 2 || columns.length > 5) {
      this.report('error', line, `分栏需要 2 到 5 列，这里有 ${columns.length} 列`)
      return columns.flatMap((c) => this.flow(c.childNodes))
    }
    const ratios = widthRatios(columns.map((c) => Number.parseFloat(attr(c, 'width-ratio') ?? '')))
    const children = columns.map((c, i) => this.container(Type.GridColumn, c, { grid_column: { width_ratio: ratios[i]! } }))
    const id = this.add(Type.Grid, line, { grid: { column_size: columns.length }, children })
    this.checkSize(id)
    return [id]
  }

  private pre(el: Element): string[] {
    const code = childElements(el).length === 1 && childElements(el)[0]!.tagName === 'code' ? childElements(el)[0]! : el
    const names = `${attr(el, 'class') ?? ''} ${attr(code, 'class') ?? ''}`
    if (/\b(?:language-)?mermaid\b/.test(names) || attr(el, 'lang') === 'mermaid') return this.whiteboard(code, el)
    const { text, unescaped } = innerSource(code, this.source.html)
    if (unescaped) this.report('warning', lineOf(el), '代码里有没转义的标签，已按原文处理', '代码里的 < 和 & 应写成 &lt; 和 &amp;')
    const name = attr(el, 'lang') ?? attr(code, 'lang') ?? names.match(/\b(?:language|lang)-([\w+#-]+)/)?.[1] ?? ''
    const language = name ? languageId(name) : 1
    if (!language) this.report('warning', lineOf(el), `飞书文档没有代码语言「${name}」，按纯文本处理`)
    const wrap = attr(el, 'wrap') !== undefined && attr(el, 'wrap') !== 'false'
    const content = text.replace(/^\r?\n/, '').replace(/\s+$/, '')
    const block = this.text(Type.Code, lineOf(el), [{ text_run: { content } }], { language: language ?? 1, wrap })
    return [...this.captionText(attr(el, 'caption'), lineOf(el)), block]
  }

  /** 飞书文档的代码块和表格没有标题，写成上方的一行加粗文字 */
  private captionText(caption: string | undefined, line: number): string[] {
    const content = caption?.replace(/\s+/g, ' ').trim()
    return content ? [this.text(Type.Text, line, [{ text_run: { content, text_element_style: { bold: true } } }])] : []
  }

  private whiteboard(el: Element, outer = el): string[] {
    const line = lineOf(outer)
    const svg = childElements(el).find((c) => c.tagName === 'svg')
    if (svg) return [this.add(Type.Board, line, {}, { diagram: { syntax: 'svg', code: svgSource(svg) } })]
    const code = innerSource(el, this.source.html).text.trim()
    const type = attr(outer, 'type') ?? (code.startsWith('@start') ? 'plantuml' : 'mermaid')
    if (type !== 'mermaid' && type !== 'plantuml') this.report('error', line, type === 'svg' ? 'SVG 画板里没有 <svg>' : `画板不支持 type="${type}"`, '可用：mermaid、plantuml、svg')
    if (!code) this.report('error', line, '画板是空的', '在 <whiteboard> 里写 Mermaid 或 PlantUML')
    return [this.add(Type.Board, line, {}, { diagram: { syntax: type === 'plantuml' ? 'plantuml' : 'mermaid', code } })]
  }

  private table(el: Element): string {
    const line = lineOf(el)
    const kind = attr(el, 'type') ?? ''
    const warn = (message: string, hint?: string, level: Problem['level'] = 'warning') => this.report(level, line, message, hint)
    const grid = readGrid(el)
    if (!grid.rows || !grid.cols) {
      warn('表格是空的', undefined, 'error')
      return this.emptyText(line)
    }
    if (kind === 'sheet') return this.add(Type.Sheet, line, {}, { sheet: readSheet(grid, warn) })
    if (kind === 'base') return this.add(Type.Bitable, line, {}, { base: readBase(grid, this.timeZone, warn) })
    if (kind) warn(`表格不支持 type="${kind}"，按普通表格处理`, '可用：sheet（电子表格）、base（多维表格）')
    if (grid.cols > 100) warn(`普通表格最多 100 列，这里有 ${grid.cols} 列`, undefined, 'error')
    if ([...descendants(el)].some((c) => /^t[dhr]$/.test(c.tagName) && (attr(c, 'background-color') ?? attr(c, 'bgcolor') ?? styleOf(c, 'background(?:-color)?')))) {
      warn('单元格底色无法通过飞书接口设置，已忽略', '需要突出时，给单元格里的文字加颜色')
    }
    if ([...descendants(el)].some((c) => /^t[dhr]$/.test(c.tagName) && /middle|bottom/.test(attr(c, 'vertical-align') ?? attr(c, 'valign') ?? styleOf(c, 'vertical-align') ?? ''))) {
      warn('单元格的垂直对齐无法通过飞书接口设置，已忽略')
    }
    const children = grid.cells.flat().map((cell) =>
      cell ? this.container(Type.TableCell, cell) : this.add(Type.TableCell, line, { children: [this.emptyText(line)] }),
    )
    const id = this.add(Type.Table, line, {
      children,
      table: {
        property: {
          row_size: grid.rows, column_size: grid.cols, column_width: grid.widths ?? autoWidths(grid.cells),
          header_row: grid.headerRow, header_column: grid.headerColumn,
        },
      },
    }, { merges: grid.merges })
    this.checkSize(id)
    return id
  }

  // ───────────────────────── 媒体 ─────────────────────────

  private figure(el: Element, style: BodyStyle): string[] {
    const caption = childElements(el).find((c) => c.tagName === 'figcaption')
    const align = this.alignOf(el).align ?? style.align
    const ids = this.flow(kids(el).filter((n) => n !== caption), { ...style, align })
    const text = caption && textContent(caption).replace(/\s+/g, ' ').trim()
    if (!text) return ids
    const image = ids.map((id) => this.blocks.get(id)!).find((b) => b.block_type === Type.Image)
    if (image) image.image!.caption = { content: text }
    else ids.push(this.text(Type.Text, lineOf(caption!), this.inline(kids(caption!)), { align: 2 }))
    return ids
  }

  private image(el: Element, align = 2): string[] {
    const src = refOf(el) ?? attr(el, 'href')?.trim() ?? ''
    const line = lineOf(el)
    if (!src) {
      this.report('error', line, '<img> 没有 src')
      return []
    }
    if (!isImageRef(src)) this.report('error', line, `不支持的图片地址：${src.slice(0, 60)}`)
    const width = Number.parseInt(attr(el, 'width') ?? styleOf(el, 'width')?.match(/^(\d+)px$/)?.[1] ?? '', 10) || undefined
    const caption = attr(el, 'caption')?.trim()
    return [this.add(Type.Image, line, { image: { align: ALIGN[attr(el, 'align') ?? ''] ?? align, ...(caption ? { caption: { content: caption } } : {}) } }, { src, width })]
  }

  /** 内嵌的 SVG 按图片处理 */
  private svg(el: Element, align = 2): string {
    const svg = svgSource(el)
    const width = Number.parseInt(attr(el, 'width') ?? '', 10) || undefined
    return this.add(Type.Image, lineOf(el), { image: { align } }, { svg, width })
  }

  private file(el: Element): string[] {
    const line = lineOf(el)
    const src = refOf(el) ?? attr(el, 'data')?.trim() ?? childElements(el).map(refOf).find(Boolean) ?? ''
    if (!src) {
      this.report('error', line, `<${el.tagName}> 没有 src`)
      return []
    }
    const name = attr(el, 'name')?.trim() || fileNameOf(src) || '附件'
    if (!isLocalRef(src)) {
      this.report('warning', line, '附件只能用本地文件，网络地址已改为链接', '把文件下载到本地后引用')
      return [this.text(Type.Text, line, [{ text_run: { content: name, text_element_style: { link: { url: src } } } }])]
    }
    const preview = el.tagName === 'video' || el.tagName === 'audio' || attr(el, 'view') === 'preview' || /preview/i.test(attr(el.parentNode as Element, 'view-type') ?? '')
    return [this.add(Type.File, line, { file: { name, view_type: preview ? 2 : 1 } }, { src })]
  }

  private iframe(el: Element): string[] {
    const src = attr(el, 'src')?.trim() ?? ''
    const line = lineOf(el)
    if (!/^https?:\/\//i.test(src) || !URL.canParse(src)) {
      this.report('error', line, '<iframe> 需要完整的网页地址', '自己写的交互内容请用自由排版模式')
      return []
    }
    const type = iframeType(src)
    if (type) return [this.add(Type.Iframe, line, { iframe: { component: { type, url: src } } })]
    this.report('warning', line, `飞书文档不能内嵌 ${new URL(src).hostname}，已改为链接`)
    return [this.text(Type.Text, line, [{ text_run: { content: attr(el, 'title') || src, text_element_style: { link: { url: src } } } }])]
  }

  // ───────────────────────── 行内 ─────────────────────────

  private inline(nodes: Node[], style: TextStyle = {}): TextElement[] {
    const out: TextElement[] = []
    this.collect(nodes, style, out)
    return tidy(out)
  }

  private collect(nodes: Node[], style: TextStyle, out: TextElement[]) {
    const push = (content: string, own: TextStyle = style) => out.push({ text_run: { content, text_element_style: own } })
    for (const node of nodes) {
      if (isText(node)) {
        push(collapse(node.value))
        continue
      }
      if (!isElement(node)) continue
      if (node.tagName === 'input') {
        if (attr(node, 'type') !== 'checkbox') this.report('error', lineOf(node), '飞书文档没有输入框', '改用说明里列出的标签')
        continue
      }
      const el = node
      const inside = (extra: TextStyle) => this.collect(el.childNodes, { ...style, ...this.colors(el), ...extra }, out)
      const styled = (element: TextElement) => {
        const body = Object.values(element)[0] as { text_element_style?: TextStyle }
        const { link: _, inline_code: __, ...rest } = style
        if (Object.keys(rest).length) body.text_element_style = rest
        out.push(element)
      }
      switch (el.tagName) {
        case 'br':
          push('\n')
          break
        case 'b': case 'strong':
          inside({ bold: true })
          break
        case 'i': case 'em':
          inside({ italic: true })
          break
        case 'u': case 'ins':
          inside({ underline: true })
          break
        case 's': case 'del': case 'strike':
          inside({ strikethrough: true })
          break
        case 'code': case 'kbd': case 'samp': case 'tt':
          inside({ inline_code: true })
          break
        case 'mark':
          inside({ background_color: this.colors(el).background_color ?? 3 })
          break
        case 'sub': case 'sup':
          this.report('warning', lineOf(el), '飞书文档没有上标和下标，按普通文字处理', '用 <latex>x^2</latex> 写上下标')
          inside({})
          break
        case 'a': {
          const url = this.link(el)
          inside(url ? { link: { url } } : {})
          break
        }
        case 'q':
          push('“')
          inside({})
          push('”')
          break
        case 'latex': {
          const content = innerSource(el, this.source.html).text.trim().replace(/^\$+|\$+$/g, '')
          if (content) styled({ equation: { content } })
          break
        }
        case 'cite':
          this.cite(el, inside, styled, push)
          break
        case 'time': {
          const stamp = Number(attr(el, 'expire-time') || Number.NaN)
          const { ms, wholeDay } = Number.isFinite(stamp) ? { ms: stamp, wholeDay: false } : parseTime(attr(el, 'datetime') ?? textContent(el), this.timeZone)
          if (Number.isNaN(ms)) {
            this.report('warning', lineOf(el), '<time> 的 datetime 无法识别，按普通文字处理', '写成 2026-12-31 或 2026-12-31 18:00')
            inside({})
          } else styled({ reminder: { expire_time: ms, is_whole_day: wholeDay } })
          break
        }
        default:
          inside({})
      }
    }
  }

  private cite(el: Element, inside: (s: TextStyle) => void, styled: (e: TextElement) => void, push: (s: string) => void) {
    const label = textContent(el).replace(/\s+/g, ' ').trim()
    const type = attr(el, 'type')
    if (type === 'user') {
      const id = attr(el, 'user-id') ?? ''
      const name = label.replace(/^@/, '')
      if (/^ou_\w+$/.test(id)) return styled({ mention_user: { user_id: id, name: name || '用户' } })
      this.report('warning', lineOf(el), '没有 user-id 的 @ 只显示为文字，不会关联到人', 'user-id 是以 ou_ 开头的飞书 open_id')
      return push(`@${name}`)
    }
    if (type === 'doc') {
      const token = attr(el, 'doc-id') ?? ''
      const link = parseFeishuLink(attr(el, 'href') ?? (/^\w{10,64}$/.test(token) ? `https://www.feishu.cn/docx/${token}` : ''))
      const objType = link && DOC_TYPES[link.kind]
      if (link && objType) return styled({ mention_doc: { token: link.token, obj_type: objType, url: link.url, title: label || '未命名文档' } })
      this.report('warning', lineOf(el), '<cite type="doc"> 需要飞书文档的 href，按普通文字处理')
    }
    inside(type ? {} : { italic: true })
  }

  private link(el: Element): string | undefined {
    const href = attr(el, 'href')?.trim()
    if (!href) return undefined
    if (href.startsWith('#')) {
      const target = safeDecode(href.slice(1))
      if (target) this.links.push({ target, line: lineOf(el) })
      return target ? `#${target}` : undefined
    }
    if (URL.canParse(href) && SCHEMES.has(new URL(href).protocol)) return new URL(href).href
    this.report('warning', lineOf(el), `链接地址无效，已去掉链接：${href.slice(0, 60)}`, '使用完整的 https:// 地址')
    return undefined
  }

  private colors(el: Element): TextStyle {
    const out: TextStyle = {}
    const text = attr(el, 'text-color') ?? attr(el, 'color') ?? styleOf(el, 'color')
    const back = attr(el, 'background-color') ?? styleOf(el, 'background(?:-color)?')
    if (text) {
      const color = textColor(text)
      if (color) out.text_color = color
      else if (!/^(inherit|initial|unset|black)$/.test(text)) this.report('warning', lineOf(el), `没有文字颜色「${text}」，已忽略`, `可用：${TEXT_COLOR_NAMES.join('、')}`)
    }
    if (back) {
      const color = background(back)
      if (color) out.background_color = color
      else if (!/^(inherit|initial|unset|transparent|none)$/.test(back)) this.report('warning', lineOf(el), `没有底色「${back}」，已忽略`, `可用：${BACKGROUND_NAMES.join('、')}`)
    }
    return out
  }

  private alignOf(el: Element): BodyStyle {
    const align = ALIGN[(attr(el, 'align') ?? styleOf(el, 'text-align') ?? '').toLowerCase()]
    return align ? { align } : {}
  }

  private bodyStyle(el: Element): BodyStyle {
    const back = attr(el, 'background-color')
    const color = back && background(back)
    if (back && !color) this.report('warning', lineOf(el), `没有底色「${back}」，已忽略`, `可用：${BACKGROUND_NAMES.join('、')}`)
    return {
      ...this.alignOf(el),
      ...(color ? { background_color: BLOCK_BACKGROUNDS[color] } : {}),
      ...(el.tagName === 'p' && attr(el, 'indent') !== undefined ? { indentation_level: 'OneLevelIndent' } : {}),
    }
  }

  // ───────────────────────── 检查 ─────────────────────────

  checkNesting(ids: string[], parent?: Block) {
    const rule = parent && FORBIDDEN[parent.block_type]
    for (const id of ids) {
      const block = this.blocks.get(id)!
      if (rule && !rule.allows(block.block_type)) {
        this.report('error', block.local.line, `${rule.name}里不能放${KIND[block.block_type] ?? '这类内容'}`, rule.hint)
      }
      this.checkNesting(block.children, block)
    }
  }

  checkLinks() {
    const anchors = new Set([...this.blocks.values()].map((b) => b.local.anchor))
    for (const { target, line } of this.links) {
      if (!anchors.has(target)) this.report('warning', line, `没有 id 为「${target}」的标题，链接点了不会跳转`)
    }
  }

  private checkSize(id: string) {
    const all = [...walk(this.blocks, [id])]
    const { line } = this.blocks.get(id)!.local
    const isTable = this.blocks.get(id)!.block_type === Type.Table
    const name = isTable ? '表格' : '分栏'
    if (all.length > MAX_REQUEST_BLOCKS) {
      this.report('error', line, `${name}内容太多，超过了飞书单次写入的上限（约 490 个单元格）`, isTable ? '数据多时用 <table type="sheet">，或拆成几个表格' : '拆成几个分栏')
    }
    if (all.filter((b) => b.block_type === Type.Image).length > MAX_REQUEST_IMAGES) {
      this.report('error', line, `一个${name}里最多 ${MAX_REQUEST_IMAGES} 张图片`, '拆成几个')
    }
  }
}

/** 单独使用的 SVG 必须带命名空间 */
function svgSource(el: Element): string {
  const own = serializeOuter(el)
  return attr(el, 'xmlns') ? own : own.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
}

/** 飞书官方工具的标签里，开放接口不能创建的那些 */
const UNSUPPORTED: Record<string, string> = {
  sheet: '新表格写成 <table type="sheet">，数据直接写在里面',
  bitable: '新表格写成 <table type="base">，数据直接写在里面',
  task: '用 <checkbox> 或多维表格代替',
  okr: '把目标写成列表或表格',
  mindnote: '用 <whiteboard type="mermaid"> 的 mindmap 代替',
  poll: '飞书没有开放创建投票的接口',
  'sub-page-list': '把子页面写成链接列表',
  'html5-block': '交互内容用自由排版模式单独写一个网页',
  synced_reference: '把内容直接写在这里',
  math: '用 <latex> 写公式',
  canvas: '画图用 <whiteboard> 或 <svg>',
}

const EMOJI_FALLBACK: Record<string, string> = { '⚠': 'exclamation', 'ℹ': 'bulb', '✔': 'white_check_mark', '✏': 'pencil', '⚙': 'wrench', '✉': 'email', '☑': 'white_check_mark' }

const checkboxOf = (el: Element): Element | undefined => {
  const first = kids(el).find((n) => !isBlank(n))
  if (!isElement(first)) return undefined
  if (first.tagName === 'input') return attr(first, 'type') === 'checkbox' ? first : undefined
  return first.tagName === 'label' || first.tagName === 'p' ? checkboxOf(first) : undefined
}
const hasBlocksExceptBox = (el: Element) => childElements(el).some((c) => c.tagName !== 'input' && (!INLINE.has(c.tagName) || hasBlocks(c)))

const CJK = '\\u2e80-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef\\u3000-\\u303f\\u2018-\\u201d'
const WRAPPED = new RegExp(`(?<=[${CJK}])[ \\t]*\\r?\\n[ \\t]*(?=[${CJK}])`, 'g')
/** 合并空白；中文之间因为源码换行产生的空格去掉 */
export const collapse = (text: string) => text.replace(WRAPPED, '').replace(/[ \t\r\n\f]+/g, ' ')

/** 去掉段首段尾和换行两侧的空格，合并样式相同的相邻文字 */
function tidy(elements: TextElement[]): TextElement[] {
  const out: TextElement[] = []
  let last = '\n'
  for (const element of elements) {
    const run = element.text_run
    if (!run) {
      out.push(element)
      last = 'x'
      continue
    }
    let content = run.content
    if (/[ \n]/.test(last)) content = content.replace(/^ +/, '')
    if (content === '\n') trimEnd(out)
    if (!content) continue
    last = content.at(-1)!
    const style = run.text_element_style ?? {}
    const previous = out.at(-1)?.text_run
    if (previous && JSON.stringify(previous.text_element_style ?? {}) === JSON.stringify(style)) previous.content += content
    else out.push({ text_run: { content, ...(Object.keys(style).length ? { text_element_style: style } : {}) } })
  }
  trimEnd(out)
  return out
}

function trimEnd(out: TextElement[]) {
  const run = out.at(-1)?.text_run
  if (!run) return
  run.content = run.content.replace(/ +$/, '')
  if (!run.content) out.pop()
}

/** 接口要求 1–99 的整数且合计 100。0.4、40、40% 都接受 */
export function widthRatios(values: number[]): number[] {
  const known = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0))
  const base = known.every(Boolean) ? known : known.map(() => 1)
  const total = base.reduce((a, b) => a + b, 0)
  const out = base.map((v) => Math.min(99, Math.max(1, Math.round((v / total) * 100))))
  out[out.indexOf(Math.max(...out))]! += 100 - out.reduce((a, b) => a + b, 0)
  return out
}

const visualLength = (text: string) => [...text].reduce((n, c) => n + (c.codePointAt(0)! > 0xff ? 2 : 1), 0)

/** 没有指定列宽时，按内容长短分配 */
export function autoWidths(cells: (Element | null)[][]): number[] {
  const cols = cells[0]?.length ?? 0
  const weights = Array.from({ length: cols }, (_, c) => {
    const lengths = cells.map((row) => (row[c] ? visualLength(textContent(row[c]).replace(/\s+/g, ' ').trim()) : 0))
    return Math.min(44, Math.max(8, ...lengths))
  })
  const total = weights.reduce((a, b) => a + b, 0)
  return weights.map((w) => Math.max(80, Math.round((PAGE_WIDTH * w) / total)))
}
