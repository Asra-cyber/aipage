import hljs from 'highlight.js'
import katex from 'katex'
import { esc } from '../lib/html.ts'
import { tagFlowchart } from './diagram.ts'
import { embedUrl } from './embeds.ts'
import { evaluateSheet } from './formula.ts'
import { LANGUAGES } from './languages.ts'
import { BLOCK_BACKGROUNDS, emojiChar } from './names.ts'
import { isLocalRef } from './source.ts'
import { toNumber } from './tables.ts'
import { type Palette, paintSvg, paletteOf } from './palettes.ts'
import { formatDate, formatSize, headingId, isHeading, plainText } from './text.ts'
import type { BaseData, Block, BodyStyle, CloudDoc, FieldKind, FieldValue, Merge, SheetData, TextBody, TextElement, TextStyle } from './types.ts'
import { Type } from './types.ts'

export interface AssetInfo {
  /** 空字符串表示文件存在，但没有写进导出的网页 */
  url: string
  size: number
  width?: number
  height?: number
}

export interface RenderOptions {
  timeZone: string
  /** 本地文件在网页里的地址；还没有上传时返回 undefined */
  asset: (ref: string) => AssetInfo | undefined
  /** 带上源码行号，网页据此知道评论的是哪一段 */
  lines?: boolean
}

/** 页面需要额外加载的能力 */
export type Feature = 'math' | 'mermaid'

export interface Rendered {
  /** 封面显示在标题上方，与正文分开 */
  cover: string
  html: string
  features: Feature[]
}

export function renderCloudDoc(doc: Pick<CloudDoc, 'blocks' | 'roots' | 'cover' | 'palette'>, options: RenderOptions): Rendered {
  const renderer = new Renderer(doc.blocks, options, paletteOf(doc.palette))
  return { cover: renderer.cover(doc.cover), html: renderer.list(doc.roots), features: [...renderer.features] }
}

const alignClass = (align: number | undefined) => (align === 2 ? 'ta-center' : align === 3 ? 'ta-right' : '')

const classAttr = (...names: (string | false | 0 | undefined)[]) => {
  const value = names.filter(Boolean).join(' ')
  return value ? ` class="${value}"` : ''
}

const bodyClasses = (style: BodyStyle | undefined) => {
  const back = style?.background_color ? BLOCK_BACKGROUNDS.indexOf(style.background_color) : 0
  return [alignClass(style?.align), back > 0 && `block-bg bg-${back}`]
}

const fold = (head: string, kids: string, folded: boolean | undefined) =>
  kids && folded !== undefined ? `<details class="fold"${folded ? '' : ' open'}><summary>${head}</summary>${kids}</details>` : head + kids

const figure = (body: string, align: number | undefined, caption = '') =>
  `<figure${classAttr('image', alignClass(align))}>${body}${caption ? `<figcaption>${esc(caption)}</figcaption>` : ''}</figure>`

const svgUrl = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`

const missing = (kind: string, ref: string) =>
  `<div class="placeholder"><p class="placeholder-kind">${kind}还没有上传</p><p class="placeholder-reason">${esc(ref)}</p></div>`

/** 代码着色。language 是 highlight.js 的语言名，没有时只转义 */
export const highlight = (source: string, language?: string): string =>
  language ? hljs.highlight(source, { language, ignoreIllegals: true }).value : esc(source)

function codeBlock(source: string, name: string, language?: string, wrap = false) {
  const body = highlight(source, language)
  return (
    `<figure class="code"><figcaption><span>${esc(name)}</span><button type="button" data-copy>复制</button></figcaption>` +
    `<pre${classAttr(wrap && 'is-wrap')} tabindex="0"><code>${body}</code></pre></figure>`
  )
}

/** 相邻的同类块要合并进同一个列表 */
const GROUPS: Record<number, [open: string, close: string]> = {
  [Type.Bullet]: ['<ul>', '</ul>'],
  [Type.Ordered]: ['<ol>', '</ol>'],
  [Type.Todo]: ['<ul class="todos">', '</ul>'],
}

/** 预览方式的附件按扩展名选择播放器 */
const PLAYERS: Record<string, (src: string, name: string) => string> = {
  video: (src, name) => `<video src="${src}" controls preload="metadata" aria-label="${name}"></video>`,
  audio: (src, name) => `<audio src="${src}" controls preload="metadata" aria-label="${name}"></audio>`,
  pdf: (src, name) => `<iframe class="pdf" src="${src}" title="${name}" loading="lazy"></iframe>`,
}
const MEDIA_EXT: Record<string, keyof typeof PLAYERS> = {
  mp4: 'video', webm: 'video', mov: 'video', m4v: 'video', mp3: 'audio', m4a: 'audio', wav: 'audio', ogg: 'audio', aac: 'audio', pdf: 'pdf',
}

const DOC_KINDS: Record<number, string> = { 1: '文档', 3: '表格', 8: '多维表格', 11: '思维笔记', 12: '文件', 15: '幻灯片', 16: '知识库', 22: '文档' }

/** 列宽之和比正文略宽的表格收进版心，明显更宽的才横向滚动 */
const FIT_WIDTH = 920
/** 列宽之和接近飞书正文的 820，说明表格本来就占满整行 */
const FULL_WIDTH = 780

class Renderer {
  readonly features = new Set<Feature>()
  private readonly blocks: Map<string, Block>
  private readonly options: RenderOptions
  private readonly palette: Palette

  constructor(blocks: Map<string, Block>, options: RenderOptions, palette: Palette) {
    this.blocks = blocks
    this.options = options
    this.palette = palette
  }

  cover(src: string): string {
    if (!src) return ''
    const url = isLocalRef(src) ? this.options.asset(src)?.url : src
    return url ? `<img class="doc-cover" src="${esc(url)}" alt="">` : missing('封面', src)
  }

  list(ids: string[]): string {
    const blocks = ids.map((id) => this.blocks.get(id)!)
    const numbers = orderedNumbers(blocks)
    let out = ''
    blocks.forEach((b, i) => {
      const group = GROUPS[b.block_type]
      if (group && blocks[i - 1]?.block_type !== b.block_type) out += group[0]
      const body = this.block(b, numbers[i]!)
      out += this.options.lines ? body.replace(/^<[a-z][a-z0-9]*/, (tag) => `${tag} data-source-line="${b.local.line}"`) : body
      if (group && blocks[i + 1]?.block_type !== b.block_type) out += group[1]
    })
    return out
  }

  private block(b: Block, number: number): string {
    if (isHeading(b.block_type)) return this.heading(b)
    const style = b.text?.style
    switch (b.block_type) {
      case Type.Text: {
        const body = this.inline(b.text)
        const kids = this.list(b.children)
        const head = body ? `<p${classAttr(...bodyClasses(style), style?.indentation_level && 'indent')}>${body}</p>` : '<p class="blank"></p>'
        return fold(head, kids && `<div class="nest">${kids}</div>`, style?.folded)
      }
      case Type.Bullet:
      case Type.Ordered:
        return (
          `<li${b.block_type === Type.Ordered ? ` value="${number}"` : ''}${b.local.anchor ? ` id="${esc(b.local.anchor)}"` : ''}${classAttr(...bodyClasses(style))}>` +
          `<div>${this.inline(b.text)}</div>${this.list(b.children)}</li>`
        )
      case Type.Todo: {
        const done = style?.done
        return (
          `<li${classAttr(done && 'is-done')}><input type="checkbox" disabled${done ? ' checked' : ''} aria-label="${done ? '已完成' : '未完成'}">` +
          `<div><div${classAttr('todo-text', ...bodyClasses(style))}>${this.inline(b.text)}</div>${this.list(b.children)}</div></li>`
        )
      }
      case Type.Code: {
        const [name, language] = LANGUAGES[style?.language ?? 1] ?? ['纯文本']
        return codeBlock(plainText(b.text), name, language, style?.wrap)
      }
      case Type.QuoteContainer:
        return `<blockquote>${this.list(b.children)}</blockquote>`
      case Type.Callout:
        return this.callout(b)
      case Type.Divider:
        return '<hr>'
      case Type.Grid:
        return `<div class="grid">${b.children
          .map((id) => this.blocks.get(id)!)
          .map((c) => `<div class="grid-col" style="flex-grow:${c.grid_column!.width_ratio}">${this.list(c.children)}</div>`)
          .join('')}</div>`
      case Type.Table:
        return this.table(b)
      case Type.Image:
        return this.image(b)
      case Type.File:
        return this.file(b)
      case Type.Iframe:
        return this.iframe(b.iframe!.component.url)
      case Type.Board: {
        const { syntax, code } = b.local.diagram!
        if (syntax === 'svg') return figure(this.svg(code, 'alt=""'), 2)
        if (syntax === 'plantuml') return `${codeBlock(code, 'PlantUML')}<p class="block-note">转成飞书文档后会显示为图</p>`
        this.features.add('mermaid')
        return `<figure class="diagram"><pre class="mermaid">${esc(tagFlowchart(code))}</pre></figure>`
      }
      case Type.ChatCard:
        return `<div class="link-card"><span>飞书群</span><a href="https://applink.feishu.cn/client/chat/open?openChatId=${encodeURIComponent(b.chat_card!.chat_id)}" target="_blank" rel="noopener noreferrer">打开群聊</a></div>`
      case Type.Sheet:
        return sheetTable(b.local.sheet!)
      case Type.Bitable:
        return this.base(b.local.base!)
    }
    return ''
  }

  private heading(b: Block): string {
    const level = b.block_type - 2
    const inner = this.inline(b.text)
    // 页面标题占用 h1，正文标题顺延一级；HTML 最多到 h6，更深的用 aria-level 表达
    const tag = level <= 5 ? `h${level + 1}` : 'div'
    const aria = level <= 5 ? '' : ` role="heading" aria-level="${level + 1}"`
    const head = `<${tag} id="${esc(headingId(b))}"${aria}${classAttr('hd', `hd-${level}`, ...bodyClasses(b.text?.style))}>${inner}</${tag}>`
    const kids = this.list(b.children)
    return fold(head, kids && `<div class="nest">${kids}</div>`, b.text?.style?.folded)
  }

  private callout(b: Block): string {
    const c = b.callout!
    const classes = classAttr(
      'callout',
      c.background_color && `bg-${c.background_color}`,
      c.border_color && `bd-${c.border_color}`,
      c.text_color && `fc-${c.text_color}`,
    )
    return (
      `<div${classes}><span class="callout-emoji" aria-hidden="true">${emojiChar(c.emoji_id) ?? ''}</span>` +
      `<div class="callout-body">${this.list(b.children)}</div></div>`
    )
  }

  private table(b: Block): string {
    const p = b.table!.property
    const covered = coverage(b.local.merges ?? [])
    const rows = Array.from({ length: p.row_size }, (_, r) => {
      const cells = Array.from({ length: p.column_size }, (_, c) => {
        const at = covered.get(`${r},${c}`)
        if (at === null) return ''
        const head = (p.header_row && r === 0) || (p.header_column && c === 0)
        const tag = head ? 'th' : 'td'
        const scope = !head ? '' : p.header_row && r === 0 ? ' scope="col"' : ' scope="row"'
        const content = this.list(this.blocks.get(b.children[r * p.column_size + c]!)!.children)
        return `<${tag}${scope}${spanAttrs(at)}>${content}</${tag}>`
      })
      return `<tr>${cells.join('')}</tr>`
    })
    const total = p.column_width.reduce((a, w) => a + w, 0)
    return (
      `<div class="table-scroll" tabindex="0"><table${classAttr('doc-table', total <= FIT_WIDTH && 'is-fit', total >= FULL_WIDTH && total <= FIT_WIDTH && 'is-full')} style="width:${total}px"><colgroup>` +
      `${p.column_width.map((w) => `<col style="width:${((w / total) * 100).toFixed(2)}%">`).join('')}</colgroup><tbody>${rows.join('')}</tbody></table></div>`
    )
  }

  /** 用了配色变量的 SVG，深浅色各出一张，由样式决定显示哪张 */
  private svg(source: string, attrs: string): string {
    const [light, dark] = [paintSvg(source, this.palette), paintSvg(source, this.palette, true)]
    const img = (svg: string, name: string) => `<img${name && ` class="${name}"`} src="${svgUrl(svg)}" ${attrs} data-zoom>`
    return light === dark ? img(light, '') : img(light, 'on-light') + img(dark, 'on-dark')
  }

  private image(b: Block): string {
    const { src, svg, width } = b.local
    const caption = b.image!.caption?.content ?? ''
    if (svg) return figure(this.svg(svg, `alt="${esc(caption || b.local.alt || '')}"${width ? ` style="width:${width}px"` : ''}`), b.image!.align, caption)
    const remote = /^(?:https?:|data:)/i.test(src!)
    const asset = remote ? { url: src!, size: 0 } as AssetInfo : this.options.asset(src!)
    if (!asset) return missing('图片', src!)
    const natural = asset.width && asset.height ? ` width="${asset.width}" height="${asset.height}"` : ''
    const shown = width ?? asset.width
    return figure(
      `<img src="${esc(asset.url)}" alt="${esc(caption)}"${natural}${shown ? ` style="width:${shown}px"` : ''} loading="lazy"${remote ? ' referrerpolicy="no-referrer"' : ''} data-zoom>`,
      b.image!.align,
      caption,
    )
  }

  private file(b: Block): string {
    const { name, view_type } = b.file!
    const asset = this.options.asset(b.local.src!)
    if (!asset) return missing('附件', b.local.src!)
    if (!asset.url) return `<div class="file"><div class="file-card"><span class="file-name">${esc(name)}</span><span class="file-size">${formatSize(asset.size)}，文件太大，没有包含在这个网页里</span></div></div>`
    const src = esc(asset.url)
    const kind = view_type === 2 ? MEDIA_EXT[name.split('.').pop()!.toLowerCase()] : undefined
    return (
      `<div class="file">${kind ? PLAYERS[kind]!(src, esc(name)) : ''}<a class="file-card" href="${src}" download="${esc(name)}">` +
      `<span class="file-name">${esc(name)}</span><span class="file-size">${formatSize(asset.size)}</span></a></div>`
    )
  }

  private iframe(href: string): string {
    const src = embedUrl(href)
    const link = `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(new URL(href).hostname)}</a>`
    if (!src) return `<div class="link-card"><span>内嵌网页</span>${link}</div>`
    return (
      `<figure class="embed"><iframe src="${esc(src)}" title="内嵌网页" loading="lazy" allowfullscreen referrerpolicy="no-referrer" ` +
      `sandbox="allow-scripts allow-same-origin allow-popups allow-forms allow-presentation"></iframe><figcaption>${link}</figcaption></figure>`
    )
  }

  private base(data: BaseData): string {
    const head = data.fields.map((f) => `<th scope="col">${esc(f.name)}</th>`).join('')
    const slots = data.fields.map((_, c) => tagSlots(data.records.map((r) => r[c]!)))
    const body = data.records.map((r) => `<tr>${r.map((v, c) => `<td${classAttr(isNumeric(data.fields[c]!.kind) && 'num')}>${this.baseCell(v, data.fields[c]!, slots[c]!)}</td>`).join('')}</tr>`).join('')
    return `<figure class="data-table"><div class="table-scroll" tabindex="0"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div></figure>`
  }

  private baseCell(value: FieldValue, field: { kind: FieldKind; currency?: string }, slots: Map<string, number>): string {
    const tag = (name: string) => `<span class="tag tag-${slots.get(name) ?? 7}">${esc(name)}</span>`
    if (value === null || value === '') return ''
    if (Array.isArray(value)) return value.map(tag).join(' ')
    if (typeof value === 'object') return `<a href="${esc(value.link)}" target="_blank" rel="noopener noreferrer">${esc(value.text)}</a>`
    switch (field.kind) {
      case 'select': return tag(String(value))
      case 'checkbox': return value ? '✓' : ''
      case 'date': {
        const time = formatDate(Number(value), 'HH:mm', this.options.timeZone)
        return formatDate(Number(value), 'yyyy/MM/dd', this.options.timeZone) + (time === '00:00' ? '' : ` ${time}`)
      }
      case 'progress': {
        const percent = Math.round(Number(value) * 100)
        return `<span class="meter"><i style="width:${Math.min(100, percent)}%"></i></span>${percent}%`
      }
      case 'rating': return '★'.repeat(Number(value))
      case 'currency': return esc(Number(value).toLocaleString('zh-CN', { style: 'currency', currency: field.currency ?? 'CNY' }))
      case 'number': return esc(Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 10 }))
    }
    return esc(value)
  }

  // ───────────────────────── 行内 ─────────────────────────

  private inline(body: TextBody | undefined): string {
    const elements = body?.elements ?? []
    const display = elements.length === 1 && Boolean(elements[0]!.equation)
    return elements.map((e) => this.element(e, display)).join('')
  }

  private element(e: TextElement, display: boolean): string {
    if (e.text_run) return decorate(esc(e.text_run.content).replace(/\n/g, '<br>'), e.text_run.text_element_style)
    if (e.mention_user) return decorate(`<span class="chip chip-user">@${esc(e.mention_user.name)}</span>`, e.mention_user.text_element_style)
    if (e.mention_doc) {
      const { url, title, obj_type } = e.mention_doc
      return `<a class="chip chip-doc" href="${esc(url)}" target="_blank" rel="noopener noreferrer"><span class="chip-kind">${DOC_KINDS[obj_type]}</span>${esc(title)}</a>`
    }
    if (e.reminder) {
      const { expire_time: ms, is_whole_day } = e.reminder
      const text = formatDate(ms, is_whole_day ? 'yyyy年MM月dd日' : 'yyyy年MM月dd日 HH:mm', this.options.timeZone)
      return `<time class="chip chip-time" datetime="${new Date(ms).toISOString()}">${text}</time>`
    }
    if (e.equation) {
      this.features.add('math')
      return decorate(katex.renderToString(e.equation.content, { displayMode: display, throwOnError: false, strict: false, trust: false }), e.equation.text_element_style)
    }
    return ''
  }
}

function decorate(body: string, style: TextStyle | undefined): string {
  if (!style) return body
  let out = body
  if (style.inline_code) out = `<code>${out}</code>`
  if (style.strikethrough) out = `<s>${out}</s>`
  if (style.underline) out = `<u>${out}</u>`
  if (style.italic) out = `<em>${out}</em>`
  if (style.bold) out = `<strong>${out}</strong>`
  const colors = [style.text_color && `fc-${style.text_color}`, style.background_color && `bg-${style.background_color}`]
  if (colors.some(Boolean)) out = `<span${classAttr(...colors)}>${out}</span>`
  const url = style.link?.url
  if (!url) return out
  return url.startsWith('#') ? `<a href="${esc(url)}">${out}</a>` : `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${out}</a>`
}

/** 常见状态用约定俗成的颜色，其余选项按出现顺序分配：蓝、橙、绿、紫、黄、红 */
const STATUS_SLOTS: [RegExp, number][] = [
  [/^(?:未|没|不|待|暂)|计划|草稿|取消|关闭/, 7], [/阻塞|延期|失败|风险|逾期|紧急|严重|拒绝|高$/, 1], [/完成|通过|上线|发布|正常|成功|解决/, 4], [/进行|处理|开发|联调|测试|审核|评审/, 5],
]
const SLOT_ORDER = [5, 2, 4, 6, 3, 1]

function tagSlots(values: FieldValue[]): Map<string, number> {
  const names = [...new Set(values.flat().filter((v) => typeof v === 'string'))]
  const known = names.map((n) => STATUS_SLOTS.find(([pattern]) => pattern.test(n))?.[1])
  // 多数选项都认得出来时才按状态上色，避免只有一两个碰巧匹配
  const isStatus = known.filter(Boolean).length * 2 > names.length
  let next = 0
  return new Map(names.map((n, i) => [n, (isStatus && known[i]) || SLOT_ORDER[next++ % SLOT_ORDER.length]!]))
}

const isNumeric = (kind: FieldKind) => kind === 'number' || kind === 'currency'

const spanAttrs = (m: Merge | undefined) => (m && m.rows > 1 ? ` rowspan="${m.rows}"` : '') + (m && m.cols > 1 ? ` colspan="${m.cols}"` : '')

/** 合并区域的左上角 → 合并信息，被覆盖的位置 → null */
function coverage(merges: Merge[]): Map<string, Merge | null> {
  const out = new Map<string, Merge | null>()
  for (const m of merges) {
    for (let r = m.row; r < m.row + m.rows; r++) for (let c = m.col; c < m.col + m.cols; c++) out.set(`${r},${c}`, null)
    out.set(`${m.row},${m.col}`, m)
  }
  return out
}

function sheetTable(data: SheetData): string {
  const covered = coverage(data.merges)
  const results = evaluateSheet(data)
  const rows = data.rows.map((line, r) => {
    const cells = line.map((cell, c) => {
      const at = covered.get(`${r},${c}`)
      if (at === null) return ''
      const name = r < data.headerRows ? 'th' : 'td'
      const result = results[r]![c]
      const numeric = typeof cell.value === 'number' || result !== null || toNumber(cell.text.replace(/%$/, '')) !== null
      const link = typeof cell.value === 'object' && cell.value.type === 'url' ? cell.value.link : undefined
      const text = link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(cell.text)}</a>` : esc(result ?? cell.text)
      return `<${name}${spanAttrs(at)}${result === null ? '' : ` title="${esc(cell.text)}"`}${classAttr(cell.align ? alignClass(cell.align + 1) : cell.align === undefined && numeric && 'num')}>${text}</${name}>`
    })
    return `<tr>${cells.join('')}</tr>`
  })
  return `<figure class="data-table"><div class="table-scroll" tabindex="0"><table><tbody>${rows.join('')}</tbody></table></div></figure>`
}

/** 有序列表编号：sequence 为数字时从该数字开始，auto 接着上一个编号 */
export function orderedNumbers(blocks: Block[]): number[] {
  let current = 0
  return blocks.map((b) => {
    if (b.block_type !== Type.Ordered) return 0
    const explicit = Number(b.text?.style?.sequence)
    current = Number.isInteger(explicit) ? explicit : current + 1
    return current
  })
}
