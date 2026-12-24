/**
 * 把文档写成 Markdown，用于下载。只用通用的写法（GitHub 风格，加上 $公式$ 和 Mermaid），在其他编辑器里也能正常显示。
 * Markdown 没有的版式换成最接近的写法：高亮块写成引用，分栏依次往下排，颜色和对齐去掉。
 */
import { evaluateSheet } from './formula.ts'
import { LANGUAGES } from './languages.ts'
import { emojiChar } from './names.ts'
import { fileNameOf, isLocalRef } from './source.ts'
import { formatDate, isHeading, plainText } from './text.ts'
import type { BaseData, Block, CloudDoc, Diagram, FieldValue, SheetData, TextBody, TextElement, TextStyle } from './types.ts'
import { Type } from './types.ts'

export interface MarkdownOptions {
  timeZone: string
  /** 本地文件和直接画的 SVG 放进压缩包，返回在 Markdown 里引用的路径。文件没有上传或太大时返回空 */
  file: (source: { ref: string } | { svg: string }) => string
}

export function toMarkdown(doc: Pick<CloudDoc, 'title' | 'cover' | 'roots' | 'blocks'>, options: MarkdownOptions): string {
  const writer = new Writer(doc.blocks, options)
  const cover = doc.cover && writer.picture(doc.cover, '')
  return `${[`# ${escapeText(doc.title)}`, cover, writer.flow(doc.roots)].filter(Boolean).join('\n\n')}\n`
}

/** 只转义真正有歧义的字符，让原文更好读 */
const escapeText = (text: string) =>
  text
    .replace(/[\\`*]|<(?=[a-z/!])|~~|\$(?=\S)|\[(?=[^\]]*\]\()|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/giu, '\\$&')
    .replace(/&(?=#?\w+;)/g, '&amp;')
    .replace(/\u00a0/g, '&nbsp;')
/** 行首的 #、-、1. 等 */
const escapeStart = (line: string) => line.replace(/^(\s*)(#{1,6}\s|[-+]\s|>|-{3,}|={3,}|\|)/, '$1\\$2').replace(/^(\s*\d+)([.)]\s)/, '$1\\$2')

const fenced = (text: string, info: string) => {
  const fence = '`'.repeat(Math.max(2, ...[...text.matchAll(/^\s*(`{3,})/gm)].map((m) => m[1]!.length)) + 1)
  return `${fence}${info}\n${text}\n${fence}`
}
const link = (text: string, url: string) => `[${text}](${/[\s()<>]/.test(url) ? `<${url.replace(/[<>]/g, encodeURIComponent)}>` : url})`
const prefix = (text: string, first: string, rest: string) => text.split('\n').map((line, i) => (i ? (line ? rest + line : rest.trimEnd()) : first + line)).join('\n')

const LIST: number[] = [Type.Bullet, Type.Ordered, Type.Todo]
const WORD = /[\p{L}\p{N}]/u
/** Markdown 按 Unicode 的标点和符号判断加粗的边界 */
const MARK = /[\p{P}\p{S}]/u

class Writer {
  private readonly blocks: Map<string, Block>
  private readonly options: MarkdownOptions

  constructor(blocks: Map<string, Block>, options: MarkdownOptions) {
    this.blocks = blocks
    this.options = options
  }

  flow(ids: string[]): string {
    let out = ''
    let number = 0
    let previous: Block | undefined
    for (const id of ids) {
      const b = this.blocks.get(id)!
      if (b.block_type === Type.Ordered) {
        const explicit = Number(b.text!.style?.sequence)
        number = Number.isInteger(explicit) ? explicit : number + 1
      }
      const text = this.block(b, number)
      if (!text) continue
      // 同一个列表的各项之间不空行；项目列表后面紧接着待办时也算同一个
      const tight = previous && LIST.includes(b.block_type) && previous.block_type === b.block_type
      out += `${out && (tight ? '\n' : '\n\n')}${text}`
      previous = b
    }
    return out
  }

  private block(b: Block, number: number): string {
    if (isHeading(b.block_type) || b.block_type === Type.Text) {
      const text = this.inline(b.text, b.block_type === Type.Text)
      // 文档标题占用一级标题，正文标题顺延一级
      const head = isHeading(b.block_type) ? (text ? `${'#'.repeat(Math.min(6, b.block_type - 1))} ${text.replace(/\\?\n/g, ' ')}` : '') : text.split('\n').map(escapeStart).join('\n')
      if (!b.children.length) return head
      return `<details${b.text!.style?.folded ? '' : ' open'}>\n<summary>${escapeHtml(plainText(b.text))}</summary>\n\n${this.flow(b.children)}\n\n</details>`
    }
    switch (b.block_type) {
      case Type.Bullet:
        return this.item(b, '- ')
      case Type.Ordered:
        return this.item(b, `${number}. `)
      case Type.Todo:
        return this.item(b, '- ', `[${b.text!.style?.done ? 'x' : ' '}] `)
      case Type.Code: {
        const [name = '', language] = LANGUAGES[b.text!.style?.language ?? 1] ?? []
        return fenced(plainText(b.text), name === '纯文本' ? '' : (language ?? name.toLowerCase()))
      }
      case Type.QuoteContainer:
        return prefix(this.flow(b.children), '> ', '> ')
      case Type.Callout:
        return prefix(this.flow(b.children), `> ${emojiChar(b.callout!.emoji_id) ?? ''} `, '> ')
      case Type.Divider:
        return '---'
      case Type.Grid:
        return b.children.map((id) => this.flow(this.blocks.get(id)!.children)).filter(Boolean).join('\n\n')
      case Type.Table:
        return this.table(b)
      case Type.Image: {
        const caption = b.image!.caption?.content ?? b.local.alt ?? ''
        return b.local.svg ? this.drawing(b.local.svg, caption) : this.picture(b.local.src!, caption)
      }
      case Type.File: {
        const { name } = b.file!
        const path = this.options.file({ ref: b.local.src! })
        return path ? link(escapeText(name), path) : `${escapeText(name)}（没有包含这个附件）`
      }
      case Type.Iframe:
        return `<${b.iframe!.component.url}>`
      case Type.Board:
        return this.diagram(b.local.diagram!)
      case Type.ChatCard:
        return link('飞书群', `https://applink.feishu.cn/client/chat/open?openChatId=${encodeURIComponent(b.chat_card!.chat_id)}`)
      case Type.Sheet:
        return this.sheet(b.local.sheet!)
      case Type.Bitable:
        return this.base(b.local.base!)
    }
    return ''
  }

  private item(b: Block, mark: string, box = ''): string {
    const text = this.inline(b.text).split('\n').map((line, i) => (box && !i ? line : escapeStart(line))).join('\n')
    const inner = this.flow(b.children)
    const first = this.blocks.get(b.children[0] ?? '')
    // 子列表紧跟着写，其他内容前空一行
    const body = inner ? `${text}${first && LIST.includes(first.block_type) ? '\n' : '\n\n'}${inner}` : text
    return prefix(box + body, mark, ' '.repeat(mark.length)).trimEnd()
  }

  picture(src: string, caption: string): string {
    const path = isLocalRef(src) ? this.options.file({ ref: src }) : src
    return path ? `!${link(caption.replace(/[\\[\]]/g, '\\$&'), path)}` : `（图片没有上传：${escapeText(fileNameOf(src))}）`
  }

  private drawing = (svg: string, caption: string) => `!${link(caption.replace(/[\\[\]]/g, '\\$&'), this.options.file({ svg }))}`

  private diagram({ syntax, code }: Diagram): string {
    return syntax === 'svg' ? this.drawing(code, '') : fenced(code, syntax)
  }

  // ───────────────────────── 表格 ─────────────────────────

  /** Markdown 的表格必须有表头，不能合并单元格：没有表头时留一行空的，合并的内容写在第一格 */
  private grid(rows: string[][], hasHead: boolean, aligns: string[] = []): string {
    const cols = Math.max(0, ...rows.map((r) => r.length))
    const line = (cells: string[]) => `| ${Array.from({ length: cols }, (_, c) => (cells[c] ?? '').trim().replace(/\\?\n/g, '<br>').replace(/\\?\|/g, '\\|')).join(' | ')} |`
    const [head, body] = hasHead ? [rows[0]!, rows.slice(1)] : [[], rows]
    return [line(head), `| ${Array.from({ length: cols }, (_, c) => aligns[c] ?? '---').join(' | ')} |`, ...body.map(line)].join('\n')
  }

  private table(b: Block): string {
    const p = b.table!.property
    const rows = Array.from({ length: p.row_size }, (_, r) =>
      Array.from({ length: p.column_size }, (_, c) => {
        const text = this.cell(this.blocks.get(b.children[r * p.column_size + c]!)!.children)
        return text && p.header_column && c === 0 && !(p.header_row && r === 0) && !/^\*\*|\n/.test(text) ? `**${text}**` : text
      }),
    )
    return this.grid(rows, p.header_row)
  }

  /** 单元格里只能写一行，各段之间用 <br> 隔开 */
  private cell(ids: string[], depth = 0): string {
    let number = 0
    return ids
      .flatMap((id) => {
        const b = this.blocks.get(id)!
        const inner = () => (b.children.length ? [this.cell(b.children, depth + 1)] : [])
        const lead = '&nbsp;&nbsp;'.repeat(depth)
        if (b.block_type === Type.Bullet) return [`${lead}• ${this.inline(b.text)}`, ...inner()]
        if (b.block_type === Type.Ordered) return [`${lead}${++number}\\. ${this.inline(b.text)}`, ...inner()]
        if (b.block_type === Type.Todo) return [`${lead}${b.text!.style?.done ? '☑' : '☐'} ${this.inline(b.text)}`, ...inner()]
        if (b.block_type === Type.Code) return [plainText(b.text).split('\n').map((line) => codeSpan(line)).join('\n')]
        if (b.block_type === Type.Board && b.local.diagram!.syntax !== 'svg') return [codeSpan(b.local.diagram!.code.replace(/\s+/g, ' '))]
        if (b.text) return [this.inline(b.text), ...inner()]
        return b.block_type === Type.Image || b.block_type === Type.File || b.block_type === Type.Iframe || b.block_type === Type.Board ? [this.block(b, 0)] : [this.cell(b.children, depth)]
      })
      .filter(Boolean)
      .join('\n')
  }

  private sheet(data: SheetData): string {
    const results = evaluateSheet(data)
    const rows = data.rows.map((row, r) => row.map((cell, c) => {
      const text = escapeText(results[r]![c] ?? cell.text)
      return typeof cell.value === 'object' && cell.value.type === 'url' ? link(text, cell.value.link!) : text
    }))
    const aligns = (data.rows[0] ?? []).map((_, c) => {
      const body = data.rows.slice(data.headerRows)
      return body.length && body.every((row) => !row[c]!.text || typeof row[c]!.value === 'number' || (typeof row[c]!.value === 'object' && (row[c]!.value as { type: string }).type === 'formula')) ? '---:' : '---'
    })
    return this.grid(rows, data.headerRows > 0, aligns)
  }

  private base(data: BaseData): string {
    const show = (value: FieldValue, c: number): string => {
      const { kind, currency } = data.fields[c]!
      if (value === null || value === false) return ''
      if (value === true) return '✓'
      if (Array.isArray(value)) return escapeText(value.join('、'))
      if (typeof value === 'object') return /^https?:/.test(value.link) ? link(escapeText(value.text), value.link) : escapeText(value.text)
      if (kind === 'date') return formatDate(Number(value), 'yyyy-MM-dd HH:mm', this.options.timeZone).replace(/ 00:00$/, '')
      if (kind === 'progress') return `${Math.round(Number(value) * 100)}%`
      if (kind === 'rating') return '★'.repeat(Number(value))
      if (kind === 'currency') return escapeText(Number(value).toLocaleString('zh-CN', { style: 'currency', currency: currency ?? 'CNY' }))
      return escapeText(String(value))
    }
    const aligns = data.fields.map((f) => (/^(number|currency|progress)$/.test(f.kind) ? '---:' : '---'))
    return this.grid([data.fields.map((f) => escapeText(f.name)), ...data.records.map((r) => r.map(show))], true, aligns)
  }

  // ───────────────────────── 行内 ─────────────────────────

  /** 单独成段的公式居中显示 */
  private inline(body: TextBody | undefined, display = false): string {
    const elements = body?.elements ?? []
    if (display && elements.length === 1 && elements[0]!.equation) return `$$\n${elements[0]!.equation.content}\n$$`
    const texts = elements.map((e) => this.plain(e))
    return elements.map((e, i) => this.span(e, texts[i]!, texts[i - 1]?.at(-1) ?? '', texts[i + 1]?.[0] ?? '')).join('').replace(/\n/g, '\\\n')
  }

  private plain(e: TextElement): string {
    return e.text_run?.content ?? plainText({ elements: [e] })
  }

  private span(e: TextElement, text: string, before: string, after: string): string {
    if (e.equation) return `$${e.equation.content.replace(/\s*\n\s*/g, ' ')}$`
    if (e.mention_doc) return link(escapeText(e.mention_doc.title), e.mention_doc.url)
    if (e.mention_user || e.reminder) return e.reminder ? formatDate(e.reminder.expire_time, e.reminder.is_whole_day ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm', this.options.timeZone) : escapeText(text)
    return decorate(text, e.text_run!.text_element_style ?? {}, before, after)
  }
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function codeSpan(text: string): string {
  if (!text.trim()) return ''
  const fence = '`'.repeat(Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length)) + 1)
  return /^`|`$/.test(text) ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`
}

/**
 * 标记要紧贴文字，两端的空格和标点移到外面：**重点：**内容 在标准的 Markdown 里不会加粗，要写成 **重点**：内容。
 * 实在分不开时用 HTML 标签。
 */
function decorate(text: string, style: TextStyle, before: string, after: string): string {
  const marks: [string, string][] = []
  if (style.strikethrough) marks.push(['~~', 'del'])
  if (style.bold) marks.push(['**', 'strong'])
  if (style.italic) marks.push(['*', 'em'])
  const inner = (s: string) => (style.inline_code ? s.split('\n').map(codeSpan).join('\n') : escapeText(s))
  const wrap = (body: string) => {
    const underlined = style.underline && body ? `<u>${body}</u>` : body
    const url = style.link?.url
    // 文内跳转在 Markdown 里没有统一的写法，只留文字
    return url && body.trim() && !url.startsWith('#') ? link(underlined, url) : underlined
  }
  if (!marks.length || !text.trim()) return wrap(inner(text))
  return text
    .split('\n')
    .map((line) => {
      const [, lead = '', core = '', tail = ''] = (style.inline_code ? /^(\s*)(.*?)(\s*)$/ : /^([\s\p{P}\p{S}]*)(.*?)([\s\p{P}\p{S}]*)$/u).exec(line) ?? []
      if (!core) return inner(line)
      const [left, right] = [lead.at(-1) ?? before, tail[0] ?? after]
      // 标记里面贴着标点、外面又贴着文字时，不会被认成加粗
      const tight = style.inline_code || MARK.test(core[0]!) || MARK.test(core.at(-1)!)
      const body = inner(core)
      const done = tight && (WORD.test(left) || WORD.test(right))
        ? marks.reduceRight((s, [, tag]) => `<${tag}>${s}</${tag}>`, body)
        : marks.reduceRight((s, [mark]) => mark + s + mark, body)
      return inner(lead) + done + inner(tail)
    })
    .map((line, i, all) => (i === 0 && all.length === 1 ? wrap(line) : line && wrap(line)))
    .join('\n')
}
