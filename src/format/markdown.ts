/**
 * 飞书文档格式的 HTML 和 Markdown 互相转换，给网页上的编辑器使用。HTML 始终是保存的原文，Markdown 只是编辑时的样子。
 *
 * 转成 Markdown 时，每个元素都会再转回 HTML 核对一遍，解析出的飞书文档内容完全相同才采用；
 * Markdown 表达不了的（合并单元格、少见的颜色等）保留 HTML 原文，所以来回切换不会丢内容。
 *
 * 标准 Markdown 之外的写法：
 *   # 标题 {#id}                      可以被 [文字](#id) 跳转
 *   ![说明](./a.png){width=600}       图片宽度
 *   $x^2$、$$x^2$$                   公式
 *   ```mermaid                       流程图等，plantuml 也可以
 *   ::: 💡 blue … :::                高亮块
 *   ::: details 标题 … :::           折叠
 *   ::: grid 40 60 … +++ … :::       分栏，+++ 隔开每一栏
 *   {widths=160,660 header-column}   写在表格上一行。电子表格 type=sheet，多维表格 type=base fields=text,select
 *   [[图 1]]                          源码里直接画的 SVG，内容另外保存
 */
import { Marked, type Token, type TokenizerAndRendererExtension, type Tokens } from 'marked'
import { parseFragment } from 'parse5'
import { parseCloudDoc } from './parse.ts'
import { attr, childElements, type Element, isBlank, isElement, isText, kids, type Node, readSource, textContent } from './source.ts'
import { readGrid } from './tables.ts'

export interface MarkdownDoc {
  title: string
  markdown: string
  /** 单独保存的 SVG 原文，与正文里的 [[图 1]] 对应 */
  parts: string[]
}

const INLINE = new Set(['a', 'b', 'br', 'cite', 'code', 'del', 'em', 'i', 'ins', 'kbd', 'latex', 'mark', 'q', 's', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'u'])
const COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray']

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const quote = (text: string) => esc(text).replace(/"/g, '&quot;')

// ───────────────────────── Markdown → HTML ─────────────────────────

interface Custom extends Tokens.Generic {
  text: string
}

/** 从 src 开头取出一个完整的 HTML 元素，中间可以有空行 */
function htmlBlock(src: string): string | undefined {
  if (src.startsWith('<!--')) {
    const end = src.indexOf('-->')
    return end < 0 ? undefined : src.slice(0, end + 3)
  }
  const [open, name = '', selfClosing] = src.match(/^<([a-z][\w-]*)(?:"[^"]*"|'[^']*'|[^'"<>])*?(\/)?>/i) ?? []
  if (!open || INLINE.has(name.toLowerCase())) return undefined
  if (selfClosing) return open
  const first = parseFragment(src, { sourceCodeLocationInfo: true }).childNodes[0]
  const at = first && 'tagName' in first ? first.sourceCodeLocation : undefined
  if (at?.endTag) return src.slice(0, at.endOffset)
  // 没有结束标签：<img>、<hr> 只取自己，忘记写的取到空行为止
  if (/^(img|hr|br|input|embed|source)$/i.test(name)) return open
  return src.split(/\n\s*\n/)[0]
}

/** ::: 开头的容器，可以嵌套；代码块里的 ::: 不算 */
function containerBlock(src: string): { raw: string; info: string; body: string } | undefined {
  const lines = src.split('\n')
  const [, info] = lines[0]!.match(/^:{3,}[ \t]*(\S.*?)[ \t]*$/) ?? []
  if (!info) return undefined
  let depth = 0
  let fence = ''
  for (const [i, line] of lines.entries()) {
    const [, mark] = line.match(/^\s*(`{3,}|~{3,})/) ?? []
    if (fence) {
      if (mark?.startsWith(fence)) fence = ''
      continue
    }
    if (mark) fence = mark
    else if (/^:{3,}[ \t]*\S/.test(line)) depth++
    else if (/^:{3,}[ \t]*$/.test(line) && --depth === 0) return { raw: lines.slice(0, i + 1).join('\n'), info, body: lines.slice(1, i).join('\n') }
  }
  return undefined
}

/** 按不在内层容器和代码块里的 +++ 拆开 */
function columnsOf(body: string): string[] {
  const out: string[][] = [[]]
  let depth = 0
  let fence = false
  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    else if (!fence && /^:{3,}[ \t]*\S/.test(line)) depth++
    else if (!fence && /^:{3,}[ \t]*$/.test(line)) depth--
    if (!fence && !depth && /^\+{3,}[ \t]*$/.test(line)) out.push([])
    else out.at(-1)!.push(line)
  }
  return out.map((lines) => lines.join('\n'))
}

/** start 用来让段落在这一行之前结束，所以只找换行之后的位置 */
const block = (name: string, start: RegExp, tokenizer: (src: string) => (Custom & { raw: string }) | undefined): TokenizerAndRendererExtension => ({
  name, level: 'block',
  start: (src) => {
    const at = src.search(start)
    return at < 0 ? undefined : at
  },
  tokenizer: (src) => tokenizer(src),
})
const inline = (name: string, mark: string, rule: RegExp): TokenizerAndRendererExtension => ({
  name, level: 'inline',
  start: (src) => {
    const at = src.indexOf(mark)
    return at < 0 ? undefined : at
  },
  tokenizer(src) {
    const match = rule.exec(src)
    return match ? { type: name, raw: match[0], text: match[1]!, tokens: name === 'math' ? [] : this.lexer.inlineTokens(match[1]!) } : undefined
  },
})

const marked = new Marked({
  gfm: true, breaks: true,
  extensions: [
    block('container', /\n:{3,}[ \t]*\S/, (src) => {
      const found = containerBlock(src)
      return found && { type: 'container', raw: found.raw, info: found.info, text: found.body }
    }),
    block('part', /\n\[\[图 \d+\]\]/, (src) => {
      const match = /^\[\[图 (\d+)\]\][ \t]*(?:\n|$)/.exec(src)
      return match ? { type: 'part', raw: match[0], text: match[1]! } : undefined
    }),
    block('grid', /\n\{[^{}\n]*\}[ \t]*\n[ \t]*\|/, (src) => {
      const match = /^\{([^{}\n]*)\}[ \t]*\n((?:[ \t]*\|.*(?:\n|$))+)/.exec(src)
      return match ? { type: 'grid', raw: match[0], info: match[1]!, text: match[2]! } : undefined
    }),
    block('mathBlock', /\n\$\$/, (src) => {
      const match = /^\$\$[ \t]*\n?([\s\S]+?)\n?[ \t]*\$\$[ \t]*(?:\n|$)/.exec(src)
      return match ? { type: 'mathBlock', raw: match[0], text: match[1]!.trim() } : undefined
    }),
    block('element', /\n<(?:[a-z]|!--)/i, (src) => {
      const raw = htmlBlock(src)
      return raw ? { type: 'element', raw, text: raw } : undefined
    }),
    // 标准规则在中文标点旁边会失效，例如 **重点：**内容，所以放宽
    inline('strong', '**', /^\*\*(?!\s)((?:\\.|[^\\])+?)(?<!\s)\*\*(?!\*)/),
    inline('em', '*', /^\*(?![\s*])((?:\\.|\*\*(?:\\.|[^\\*])+\*\*|[^*\\])+?)(?<!\s)\*(?!\*)/),
    inline('del', '~~', /^~~(?!\s)((?:\\.|[^\\])+?)(?<!\s)~~/),
    inline('math', '$', /^\$(?![\s$])((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/),
  ],
  tokenizer: {
    // 缩进、下划线标题和引用式链接在日常写作里多半是误触发
    code: () => undefined,
    lheading: () => undefined,
    def: () => undefined,
  },
})

const attrs = (info: string): Record<string, string> =>
  Object.fromEntries([...info.matchAll(/([\w-]+)(?:=("[^"]*"|\S+))?/g)].map((m) => [m[1]!, (m[2] ?? '').replace(/^"|"$/g, '')]))

class Writer {
  private readonly parts: string[]
  constructor(parts: string[]) {
    this.parts = parts
  }

  blocks = (tokens: Token[]): string[] => tokens.map((t) => this.block(t)).filter(Boolean)

  /** 容器里的内容重新按块解析 */
  nested = (source: string): string => this.blocks(marked.lexer(source)).join('\n')

  block(token: Token): string {
    switch (token.type) {
      case 'space':
        return ''
      case 'heading': {
        const { depth } = token as Tokens.Heading
        const [, id] = token.raw.match(/\{#([^\s{}]+)\}\s*$/) ?? []
        const text = this.inline(token.tokens ?? [])
        return `<h${depth}${id ? ` id="${quote(id)}"` : ''}>${id ? text.replace(/\s*\{#[^\s{}]+\}\s*$/, '') : text}</h${depth}>`
      }
      case 'paragraph':
      case 'text':
        return this.paragraph(token as Tokens.Paragraph)
      case 'hr':
        return '<hr>'
      case 'code': {
        const { lang = '', text } = token as Tokens.Code
        const [name = '', ...flags] = lang.trim().split(/\s+/)
        if (name === 'mermaid' || name === 'plantuml') return `<whiteboard type="${name}">${esc(text)}</whiteboard>`
        return `<pre${name ? ` lang="${quote(name)}"` : ''}${flags.includes('wrap') ? ' wrap' : ''}><code>${esc(text)}</code></pre>`
      }
      case 'blockquote':
        return `<blockquote>\n${this.blocks((token as Tokens.Blockquote).tokens).join('\n')}\n</blockquote>`
      case 'list':
        return this.list(token as Tokens.List)
      case 'table':
        return this.table(token as Tokens.Table, {})
      case 'grid': {
        const [table] = marked.lexer((token as Custom).text)
        return table?.type === 'table' ? this.table(table as Tokens.Table, attrs(String((token as Custom).info))) : `<p>${esc(token.raw)}</p>`
      }
      case 'container':
        return this.container(String((token as Custom).info), (token as Custom).text)
      case 'mathBlock':
        return `<p><latex>${esc((token as Custom).text)}</latex></p>`
      case 'part':
        return this.parts[Number((token as Custom).text) - 1] ?? `<p>${esc(token.raw.trim())}</p>`
      case 'element':
      case 'html':
        return token.raw.trim()
    }
    return `<p>${esc(token.raw)}</p>`
  }

  private paragraph(token: Tokens.Paragraph): string {
    const tokens = (token.tokens ?? []).filter((t) => t.type !== 'text' || t.raw.trim())
    const [first, second] = tokens
    if (first?.type === 'image' && (tokens.length === 1 || (tokens.length === 2 && second!.type === 'text' && /^\{[^{}]*\}\s*$/.test(second!.raw)))) {
      const { width } = second ? attrs(second.raw.trim().slice(1, -1)) : {}
      return this.image(first as Tokens.Image, width)
    }
    return `<p>${this.inline(token.tokens ?? [])}</p>`
  }

  private image({ href, text }: Tokens.Image, width?: string): string {
    return `<img src="${quote(href)}"${width ? ` width="${quote(width)}"` : ''}${text ? ` caption="${quote(text)}"` : ''}>`
  }

  private container(info: string, body: string): string {
    const [name = '', ...rest] = info.split(/\s+/)
    if (name === 'details') return `<details><summary>${this.inline(marked.Lexer.lexInline(info.slice(8).trim() || '详情', marked.defaults))}</summary>\n${this.nested(body)}\n</details>`
    if (name === 'grid') {
      const columns = columnsOf(body)
      return `<grid>\n${columns.map((c, i) => `<column${rest[i] ? ` width-ratio="${Number(rest[i]) / 100}"` : ''}>\n${this.nested(c)}\n</column>`).join('\n')}\n</grid>`
    }
    const color = rest.find((r) => COLORS.includes(r))
    return `<callout emoji="${quote(name)}"${color ? ` background-color="light-${color}" border-color="${color}"` : ''}>\n${this.nested(body)}\n</callout>`
  }

  private list(list: Tokens.List): string {
    const out: string[] = []
    let open = false
    const tag = list.ordered ? 'ol' : 'ul'
    const start = list.ordered && Number(list.start) !== 1 ? ` start="${list.start}"` : ''
    for (const item of list.items) {
      const [first, ...rest] = item.tokens.filter((t) => t.type !== 'space' && t.type !== 'checkbox')
      const leading = first && (first.type === 'text' || first.type === 'paragraph') && !(first as Tokens.Text).tokens?.some((t) => t.type === 'image')
      const text = leading ? this.inline((first as Tokens.Text).tokens ?? []) : ''
      const inner = this.blocks(leading ? rest : first ? [first, ...rest] : [])
      const content = `${text}${inner.length ? `\n${inner.join('\n')}\n` : ''}`
      if (item.task) {
        if (open) out.push(`</${tag}>`)
        open = false
        out.push(`<checkbox${item.checked ? ' done="true"' : ''}>${content}</checkbox>`)
      } else {
        if (!open) out.push(`<${tag}${out.length ? '' : start}>`)
        open = true
        out.push(`  <li>${content}</li>`)
      }
    }
    if (open) out.push(`</${tag}>`)
    return out.join('\n')
  }

  private table(table: Tokens.Table, options: Record<string, string>): string {
    const { type = '', widths = '', fields = '' } = options
    const kinds = fields.split(',')
    const align = (c: number) => (table.align[c] ? ` align="${table.align[c]}"` : '')
    const cell = (tag: 'th' | 'td', c: number, tokens: Token[], extra = '') => `<${tag}${extra}${align(c)}>${this.inline(tokens)}</${tag}>`
    const field = (c: number) => {
      const [kind = '', currency] = (kinds[c] ?? '').split(':')
      return type === 'base' && kind && kind !== 'text' ? ` type="${quote(kind)}"${currency ? ` currency="${quote(currency)}"` : ''}` : ''
    }
    const lead = 'header-column' in options ? 'th' : 'td'
    const rows = [
      table.header.map((h, c) => cell('no-header' in options ? (c ? 'td' : lead) : 'th', c, h.tokens, field(c))),
      ...table.rows.map((row) => row.map((d, c) => cell(c ? 'td' : lead, c, d.tokens))),
    ]
    const cols = widths ? `  <colgroup>${widths.split(',').map((w) => `<col width="${quote(w)}">`).join('')}</colgroup>\n` : ''
    return `<table${type ? ` type="${quote(type)}"` : ''}>\n${cols}${rows.map((r) => `  <tr>${r.join('')}</tr>`).join('\n')}\n</table>`
  }

  inline(tokens: Token[]): string {
    return tokens.map((t) => this.span(t)).join('')
  }

  private span(token: Token): string {
    const inside = () => this.inline((token as Tokens.Strong).tokens ?? [])
    switch (token.type) {
      case 'strong':
        return `<strong>${inside()}</strong>`
      case 'em':
        return `<em>${inside()}</em>`
      case 'del':
        return `<del>${inside()}</del>`
      case 'codespan':
        return `<code>${esc((token as Tokens.Codespan).text)}</code>`
      case 'br':
        return '<br>'
      case 'math':
        return `<latex>${esc((token as Custom).text)}</latex>`
      case 'link':
        return `<a href="${quote((token as Tokens.Link).href)}">${inside()}</a>`
      case 'image':
        return this.image(token as Tokens.Image)
      case 'html':
        return token.raw
      case 'escape':
        return esc((token as Tokens.Escape).text)
      case 'text':
        // 原文里的 &nbsp; 等实体保持不变
        return (token as Tokens.Text).tokens ? inside() : token.raw.replace(/&(?!#?\w+;)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    }
    return esc(token.raw)
  }
}

/** 正文转成 HTML。lines 记录每行 HTML 来自 Markdown 的第几行，用来定位问题 */
function bodyOf(markdown: string, parts: string[]): { html: string; lines: number[] } {
  const writer = new Writer(parts)
  const out: string[] = []
  const lines: number[] = []
  let line = 1
  for (const token of marked.lexer(markdown.replace(/\r\n?/g, '\n'))) {
    const html = writer.block(token)
    if (html) {
      const at = line + (token.raw.match(/^\n*/)?.[0].length ?? 0)
      const rows = html.split('\n')
      out.push(html)
      lines.push(...rows.map(() => at))
    }
    line += token.raw.split('\n').length - 1
  }
  return { html: out.join('\n'), lines }
}

/** 用编辑后的 Markdown 替换正文和标题，<head> 里的其他设置不变 */
export function fromMarkdown(base: string, doc: MarkdownDoc): { html: string; lines: number[] } {
  const body = bodyOf(doc.markdown, doc.parts)
  const { html, body: element, head } = readSource(base)
  const at = element.sourceCodeLocation
  const title = childElements(head).find((e) => e.tagName === 'title')?.sourceCodeLocation
  // 省略了 <body> 标签时，从第一个正文节点开始都算正文
  const first = element.childNodes[0]?.sourceCodeLocation?.startOffset
  const [from, to] = at?.startTag ? [at.startTag.endOffset, at.endTag?.startOffset ?? html.length] : [first ?? html.length, html.length]
  const tag = `<title>${esc(doc.title)}</title>`
  const start = title ? html.slice(0, title.startOffset) + tag + html.slice(title.endOffset, from) : /<head[^>]*>/i.test(html) ? html.slice(0, from).replace(/<head[^>]*>/i, (m) => `${m}\n${tag}`) : `${tag}\n${html.slice(0, from)}`
  const before = `${start.replace(/\s+$/, '')}\n`
  const offset = before.split('\n').length - 1
  return { html: `${before}${body.html}\n${html.slice(to).replace(/^\s+/, '')}`, lines: [...Array<number>(offset).fill(0), ...body.lines] }
}

// ───────────────────────── HTML → Markdown ─────────────────────────

/** 去掉块编号和行号后的内容，用来判断两段 HTML 是否等价 */
function meaning(body: string): string {
  const doc = parseCloudDoc(readSource(`<!DOCTYPE html><html><head><title>\u0001</title></head><body>${body}</body></html>`), 'Asia/Shanghai')
  const read = (id: string): unknown => {
    const { block_id: _, children, local: { line: __, ...local }, ...rest } = doc.blocks.get(id)!
    return [rest, local, children.map(read)]
  }
  return JSON.stringify([doc.roots.map(read), doc.problems.filter((p) => p.level === 'error').map((p) => p.message)])
}

const same = (a: string, b: string) => {
  try {
    return meaning(a) === meaning(b)
  } catch {
    return false
  }
}

/** 会被当成标记的字符。strict 时全部转义，平时只转义真正有歧义的，让原文更好读 */
const escapeText = (text: string, strict: boolean) => {
  const plain = text.replace(/&(?=#?\w+;)/g, '&amp;').replace(/\u00a0/g, '&nbsp;')
  return strict
    ? plain.replace(/[\\`*_[\]<>$~|#+!{}]/g, '\\$&').replace(/(https?|ftp):/g, '$1\\:').replace(/(www)\./g, '$1\\.').replace(/@/g, '\\@')
    : plain.replace(/[\\`*]|<(?=[a-z/!])|~~|\$(?=\S)|\[(?=[^\]]*\]\()/gi, '\\$&')
}
/** 行首的 #、-、1. 等 */
const escapeStart = (line: string) => line.replace(/^(\s*)(#{1,6}\s|[-+]\s|>|:{3,}|\+{3}|-{3,}|={3,}|\||\{|\[\[)/, '$1\\$2').replace(/^(\s*\d+)([.)]\s)/, '$1\\$2')

class Reader {
  private readonly html: string
  readonly parts: string[]
  /** 0 只转义有歧义的字符，1 全部转义，2 连粗体斜体也用标签写 */
  private level = 0
  constructor(html: string, parts: string[]) {
    this.html = html
    this.parts = parts
  }

  private raw(el: Node): string {
    const at = el.sourceCodeLocation
    return at ? this.html.slice(at.startOffset, at.endOffset) : ''
  }

  /** 能准确表达就用 Markdown，否则保留 HTML 原文 */
  private block(el: Element): string {
    const raw = this.raw(el)
    for (const level of [0, 1, 2]) {
      const outer = this.level
      this.level = level
      const text = this.convert(el)
      this.level = outer
      if (text !== null && same(bodyOf(text, this.parts).html, raw)) return text
    }
    if (/^(svg|whiteboard|figure)$/.test(el.tagName) && /<svg[\s>]/i.test(raw)) {
      const known = this.parts.indexOf(raw)
      return `[[图 ${known < 0 ? this.parts.push(raw) : known + 1}]]`
    }
    return raw
  }

  flow(nodes: Node[]): string {
    const out: { text: string; list?: string; todo?: boolean }[] = []
    let run: Node[] = []
    const flush = () => {
      if (run.some((n) => !isBlank(n))) {
        const html = run.map((n) => this.raw(n)).join('')
        const text = escapeStart(this.inline(run).trim())
        out.push({ text: same(bodyOf(text, this.parts).html, html) ? text : `<p>${html.trim()}</p>` })
      }
      run = []
    }
    for (const node of nodes) {
      if (node.nodeName === '#comment') {
        flush()
        out.push({ text: this.raw(node) })
      } else if (!isElement(node) || INLINE.has(node.tagName)) run.push(node)
      else if (/^(div|section|article|main|header|footer)$/.test(node.tagName) && !node.attrs.length) {
        flush()
        const inner = this.flow(node.childNodes)
        if (inner) out.push({ text: inner })
      } else {
        flush()
        const list = { ul: '-', checkbox: '-', ol: '1' }[node.tagName]
        let text = this.block(node)
        const previous = out.at(-1)
        const todo = node.tagName === 'checkbox' && /^- \[/.test(text)
        if (todo && previous?.todo) {
          previous.text += `\n${previous.text.startsWith('*') ? text.replace(/^- /, '* ') : text}`
          continue
        }
        // 相邻的两个列表换一种符号，否则会连成一个
        if (list && previous?.list === list) {
          text = list === '-' ? text.replace(/^- /gm, '* ') : text.replace(/^(\d+)\. /gm, '$1) ')
          out.push({ text, list: `${list}'`, todo })
        } else out.push(list ? { text, list, todo } : { text })
      }
    }
    flush()
    return out.map((o) => o.text).filter(Boolean).join('\n\n')
  }

  private convert(el: Element): string | null {
    const tag = el.tagName
    const text = () => this.inline(kids(el)).trim()
    if (/^h[1-6]$/.test(tag)) {
      const id = attr(el, 'id')
      return `${'#'.repeat(Number(tag[1]))} ${text().replace(/\n/g, ' ')}${id ? ` {#${id}}` : ''}`
    }
    switch (tag) {
      case 'p': {
        const only = childElements(el)
        if (only.length === 1 && only[0]!.tagName === 'latex' && textContent(el).trim() === textContent(only[0]!).trim()) return `$$\n${textContent(only[0]!).trim()}\n$$`
        if (only.some((c) => !INLINE.has(c.tagName))) return this.flow(el.childNodes)
        return text().split('\n').map(escapeStart).join('\n')
      }
      case 'ul':
      case 'ol':
        return this.list(el)
      case 'checkbox':
        return this.item(el, `- [${attr(el, 'done') === 'true' || attr(el, 'done') === '' || attr(el, 'checked') !== undefined ? 'x' : ' '}] `, '  ')
      case 'blockquote':
        return this.flow(el.childNodes).split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n')
      case 'hr':
        return '---'
      case 'pre':
        return this.code(el)
      case 'whiteboard': {
        const type = attr(el, 'type') ?? 'mermaid'
        const code = textContent(el).trim()
        return type === 'mermaid' || type === 'plantuml' ? fenced(code, type) : null
      }
      case 'details': {
        const summary = childElements(el).find((c) => c.tagName === 'summary')
        if (!summary || attr(el, 'open') !== undefined) return null
        return `::: details ${this.inline(kids(summary)).trim()}\n${this.flow(kids(el).filter((n) => n !== summary))}\n:::`
      }
      case 'callout': {
        const border = attr(el, 'border-color')
        const back = attr(el, 'background-color')
        if (border && back !== `light-${border}`) return null
        return `::: ${attr(el, 'emoji')?.trim() || '💡'}${border ? ` ${border}` : ''}\n${this.flow(el.childNodes)}\n:::`
      }
      case 'grid': {
        const columns = childElements(el)
        const ratios = columns.map((c) => Number.parseFloat(attr(c, 'width-ratio') ?? ''))
        const known = ratios.every((r) => r > 0) ? ` ${ratios.map((r) => Math.round(r * 1000) / 10).join(' ')}` : ''
        return `::: grid${known}\n${columns.map((c) => this.flow(c.childNodes)).join('\n+++\n')}\n:::`
      }
      case 'table':
        return this.table(el)
      case 'img':
        return this.image(el)
      case 'figure': {
        const [img, caption, ...others] = childElements(el)
        return img?.tagName === 'img' && !others.length && (!caption || caption.tagName === 'figcaption') ? this.image(img, caption && textContent(caption).replace(/\s+/g, ' ').trim()) : null
      }
    }
    return null
  }

  private image(el: Element, caption = attr(el, 'caption')?.trim() ?? ''): string {
    const src = (attr(el, 'src') ?? attr(el, 'path')?.replace(/^@/, '') ?? '').trim()
    const width = attr(el, 'width')
    return `![${caption.replace(/[\\[\]]/g, '\\$&')}](${/[\s()]/.test(src) ? `<${src}>` : src})${width ? `{width=${width}}` : ''}`
  }

  private code(el: Element): string | null {
    const [inner] = childElements(el)
    const text = textContent(inner ?? el).replace(/^\n/, '').replace(/\s+$/, '')
    const lang = attr(el, 'lang') ?? attr(inner ?? el, 'class')?.match(/language-([\w+#-]+)/)?.[1] ?? ''
    return fenced(text, `${lang}${attr(el, 'wrap') !== undefined ? ' wrap' : ''}`)
  }

  private item(el: Element, mark: string, indent: string): string {
    const nodes = kids(el)
    let at = nodes.findIndex((n) => isElement(n) && !INLINE.has(n.tagName))
    if (at < 0) at = nodes.length
    let own = nodes.slice(0, at)
    let rest = nodes.slice(at)
    if (own.every(isBlank) && isElement(rest[0]) && rest[0].tagName === 'p') {
      own = kids(rest[0])
      rest = rest.slice(1)
    }
    const first = this.inline(own).trim().split('\n').map(escapeStart).join(`\n${indent}`)
    const inner = this.flow(rest)
    // 子列表紧跟着写，其他内容前空一行
    const gap = /^(?:[-*]|\d+[.)]) /.test(inner) ? '\n' : '\n\n'
    return `${mark}${first}${inner ? gap + inner.split('\n').map((l) => l && indent + l).join('\n') : ''}`
  }

  private list(el: Element): string | null {
    const items = childElements(el)
    if (items.some((i) => i.tagName !== 'li')) return null
    const start = Number(attr(el, 'start') ?? 1)
    return items
      .map((li, i) => {
        const mark = el.tagName === 'ol' ? `${start + i}. ` : '- '
        return this.item(li, mark, ' '.repeat(mark.length))
      })
      .join('\n')
  }

  private table(el: Element): string | null {
    const grid = readGrid(el)
    const kind = attr(el, 'type') ?? ''
    if (!grid.rows || grid.merges.length || grid.cells.flat().some((c) => !c) || childElements(el).some((c) => c.tagName === 'caption')) return null
    const cell = (c: Element) => {
      const [only, ...others] = kids(c).filter((n) => !isBlank(n))
      const nodes = isElement(only) && only.tagName === 'p' && !others.length ? kids(only) : kids(c)
      return this.inline(nodes).trim().replace(/\n/g, '<br>').replace(/\\?\|/g, '\\|')
    }
    const rows = grid.cells.map((row) => row.map((c) => cell(c!)))
    const aligns = Array.from({ length: grid.cols }, (_, c) => {
      const all = new Set(grid.cells.map((row) => attr(row[c]!, 'align') ?? ''))
      return { left: ':---', center: ':---:', right: '---:' }[[...all][0]!] ?? '---'
    })
    const fields = kind === 'base' ? grid.cells[0]!.map((c) => `${attr(c!, 'type') ?? 'text'}${attr(c!, 'currency') ? `:${attr(c!, 'currency')}` : ''}`) : []
    const options = [
      kind && `type=${kind}`,
      fields.some((f) => f !== 'text') && `fields=${fields.join(',')}`,
      grid.widths && `widths=${grid.widths.join(',')}`,
      grid.headerColumn && 'header-column',
      !grid.headerRow && 'no-header',
    ].filter(Boolean)
    const line = (cells: string[]) => `| ${cells.join(' | ')} |`
    return [...(options.length ? [`{${options.join(' ')}}`] : []), line(rows[0]!), line(aligns), ...rows.slice(1).map(line)].join('\n')
  }

  private inline(nodes: Node[]): string {
    return nodes.map((n) => this.span(n)).join('')
  }

  private span(node: Node): string {
    if (isText(node)) return escapeText(node.value.replace(/[ \t\r\n\f]+/g, ' '), this.level > 0)
    if (!isElement(node)) return ''
    const el = node
    const inside = this.inline(el.childNodes)
    const plain = !el.attrs.length
    const marks = plain && this.level < 2
    // 标记要紧贴文字，两端的空格移到外面
    const wrap = (mark: string) => (inside.trim() ? inside.replace(/^(\s*)([\s\S]*?)(\s*)$/, `$1${mark}$2${mark}$3`) : inside)
    switch (el.tagName) {
      case 'br':
        return '\n'
      case 'b': case 'strong':
        if (marks) return wrap('**')
        break
      case 'i': case 'em':
        if (marks) return wrap('*')
        break
      case 's': case 'del': case 'strike':
        if (marks) return wrap('~~')
        break
      case 'code': {
        const text = textContent(el)
        if (plain && !childElements(el).length && text.trim() && !text.includes('\n')) {
          const fence = '`'.repeat(Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length)) + 1)
          return /^`|`$/.test(text) ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`
        }
        break
      }
      case 'latex': {
        const text = textContent(el).trim()
        if (plain && !childElements(el).length && !/[\n$]/.test(text)) return `$${text}$`
        break
      }
      case 'a': {
        const href = attr(el, 'href')?.trim()
        if (href && el.attrs.length === 1) return `[${inside}](${/[\s()<>]/.test(href) ? `<${href}>` : href})`
        break
      }
    }
    const at = el.sourceCodeLocation
    if (!at?.startTag || !at.endTag) return inside
    // 颜色、@人、日期等保留标签，里面的文字仍然可以直接改
    if (el.tagName === 'latex' || el.tagName === 'code') return this.raw(el)
    return this.html.slice(at.startOffset, at.startTag.endOffset) + inside + this.html.slice(at.endTag.startOffset, at.endOffset)
  }
}

function fenced(text: string, info: string): string {
  const fence = '`'.repeat(Math.max(2, ...[...text.matchAll(/^`{3,}/gm)].map((m) => m[0].length)) + 1)
  return `${fence}${info}\n${text}\n${fence}`
}

export function toMarkdown(input: string): MarkdownDoc {
  const source = readSource(input)
  const parts: string[] = []
  const markdown = new Reader(source.html, parts).flow(source.body.childNodes)
  const at = source.body.sourceCodeLocation
  const body = at?.startTag ? source.html.slice(at.startTag.endOffset, at.endTag?.startOffset) : source.body.childNodes.map((n) => source.html.slice(n.sourceCodeLocation?.startOffset, n.sourceCodeLocation?.endOffset)).join('')
  if (same(bodyOf(markdown, parts).html, body)) return { title: source.title, markdown, parts }
  // 单个元素都能还原，合在一起却不同，说明相邻内容互相影响，这时整篇保留原文
  return { title: source.title, markdown: body.trim(), parts: [] }
}
