import katex from 'katex'
import { evaluateSheet } from '../format/formula.ts'
import { LANGUAGES } from '../format/languages.ts'
import { BLOCK_BACKGROUNDS } from '../format/names.ts'
import { type Palette, paletteOf } from '../format/palettes.ts'
import { orderedNumbers } from '../format/render.ts'
import { toNumber } from '../format/tables.ts'
import { formatDate, isHeading, plainText, walk } from '../format/text.ts'
import { type Block, type CloudDoc, type FieldKind, type FieldValue, type Merge, type TextBody, type TextElement, type TextStyle, Type } from '../format/types.ts'
import { esc } from '../lib/html.ts'
import type { Switched } from './to-feishu.ts'

const HUES = ['red', 'orange', 'yellow', 'green', 'blue', 'purple']
/** 飞书的颜色编号换回名字，1–6 浅色，8–13 深一级 */
const BACKS: Record<number, string> = { 7: 'medium-gray', 14: 'gray', 15: 'light-gray' }
HUES.forEach((hue, i) => {
  BACKS[i + 1] = `light-${hue}`
  BACKS[i + 8] = hue
})
/** 飞书文档配色里的变量对应到自由排版的变量，其余颜色换成实际的色值 */
const COLORS: Record<string, string> = {
  ink: 'var(--ink)', 'ink-2': 'var(--soft)', line: 'var(--line)', paper: 'var(--bg)', fill: 'var(--panel)', spark: 'var(--accent)', button: 'var(--accent)', 'on-button': 'var(--on-accent)',
}
/** 单色渐变换成强调色由浅到深 */
for (let i = 1; i <= 6; i++) COLORS[`ramp-${i}`] = `color-mix(in srgb,var(--accent) ${i * 17 - 2}%,var(--bg))`
const VIDEO = /\.(?:mp4|webm|mov|m4v)$/i
const AUDIO = /\.(?:mp3|m4a|wav|ogg|aac)$/i
const LONG_LEAD = 160

/** 把飞书文档换成自由排版的网页，尽量用上预设风格的版式 */
export function toFree(doc: CloudDoc, style: string, timeZone: string): Switched {
  const writer = new Writer(doc, timeZone)
  const body = writer.page()
  return {
    html: `<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="mode" content="free">\n<meta name="style" content="${esc(style)}">\n${doc.cover ? `<meta name="cover" content="${esc(doc.cover)}">\n` : ''}<title>${esc(doc.title)}</title>\n</head>\n<body>\n${body}\n</body>\n</html>\n`,
    lost: [...writer.lost],
  }
}

class Writer {
  readonly lost = new Set<string>()
  private readonly doc: CloudDoc
  private readonly palette: Palette
  private readonly timeZone: string
  /** 正文里最高一级的标题，对应网页的 h2 */
  private readonly top: number

  constructor(doc: CloudDoc, timeZone: string) {
    this.doc = doc
    this.timeZone = timeZone
    this.palette = paletteOf(doc.palette)
    const levels = [...walk(doc.blocks, doc.roots)].filter((b) => isHeading(b.block_type)).map((b) => b.block_type)
    this.top = levels.length ? Math.min(...levels) : Type.Heading1
  }

  private blocksOf = (ids: string[]) => ids.map((id) => this.doc.blocks.get(id)!)

  page(): string {
    let blocks = this.blocksOf(this.doc.roots)
    const { header, rest } = this.header(blocks)
    blocks = rest
    // 结尾是分割线加灰色小字时，当作页脚
    const last = blocks.findLastIndex((b) => b.block_type === Type.Divider)
    const tail = last < 0 ? [] : blocks.slice(last + 1)
    const footer = tail.length > 0 && tail.length <= 3 && tail.every((b) => isPlain(b) && isGray(b)) ? `<footer>${tail.map((b) => `<p>${this.inline(b.text, 'gray')}</p>`).join('')}</footer>` : ''
    if (footer) blocks = blocks.slice(0, last)

    const sections: Block[][] = [[]]
    for (const b of blocks) {
      if (b.block_type === this.top && !foldedOf(b)) sections.push([])
      sections.at(-1)!.push(b)
    }
    const cover = this.doc.cover ? `<figure class="cover-image"><img src="${esc(this.doc.cover)}" alt=""></figure>\n` : ''
    const main = sections
      .map((list, i) => `${i === 0 ? cover : ''}${this.list(list)}`)
      .filter((body) => body.trim())
      .map((body) => `<section>\n${body.trim()}\n</section>`)
    return `${header}\n<main>\n${main.join('\n')}\n</main>${footer ? `\n${footer}` : ''}`
  }

  /** 开头的几段放进封面：灰色小字、加粗的主标题、一段导语、灰色落款 */
  private header(blocks: Block[]): { header: string; rest: Block[] } {
    let at = 0
    const take = (test: (b: Block) => boolean) => (blocks[at] && isPlain(blocks[at]!) && test(blocks[at]!) ? blocks[at++] : undefined)
    const label = take(isGray)
    const early = label && take(isGray)
    // 正文可能碰巧以加粗的一句开头，前面有灰色小字时才认作主标题
    const headline = label && take(isBold)
    const isLead = (b: Block) => !isGray(b) && !isBold(b) && plainText(b.text).length <= LONG_LEAD
    let lead = take(isLead)
    // 开头的高亮块只有一句话时，也是导语
    const [only, more] = blocks[at]?.block_type === Type.Callout ? this.blocksOf(blocks[at]!.children) : []
    if (!lead && only && !more && isPlain(only) && isLead(only)) {
      lead = only
      at++
    }
    const byline = early ?? (lead ? take(isGray) : undefined)
    const line = (name: string, b: Block | undefined) => (b ? `\n  <p class="${name}">${this.inline(b.text, name === 'lead' ? '' : 'gray')}</p>` : '')
    // 主标题和文档标题不同时，封面上用主标题
    const title = headline ? this.inline(headline.text, 'bold') : esc(this.doc.title)
    return { header: `<header class="cover">${line('label', label)}\n  <h1>${title}</h1>${line('lead', lead)}${line('byline', byline)}\n</header>`, rest: blocks.slice(at) }
  }

  // ───────────────────────── 块 ─────────────────────────

  private list(blocks: Block[]): string {
    const numbers = orderedNumbers(blocks)
    const out: string[] = []
    for (let i = 0; i < blocks.length; i++) {
      const type = blocks[i]!.block_type
      if (type !== Type.Bullet && type !== Type.Ordered && type !== Type.Todo) {
        out.push(this.block(blocks[i]!))
        continue
      }
      let end = i
      while (blocks[end + 1]?.block_type === type) end++
      out.push(this.items(blocks.slice(i, end + 1), numbers.slice(i, end + 1)))
      i = end
    }
    return out.filter(Boolean).join('\n')
  }

  private items(blocks: Block[], numbers: number[]): string {
    const type = blocks[0]!.block_type
    const nest = (b: Block) => this.list(this.blocksOf(b.children))
    if (type === Type.Todo) {
      return `<ul style="list-style:none;padding-left:0">${blocks.map((b) => `<li><input type="checkbox" disabled${b.text!.style?.done ? ' checked' : ''}> ${this.inline(b.text)}${nest(b)}</li>`).join('')}</ul>`
    }
    // 每一项都是加粗的标题加说明，就是一组步骤
    if (type === Type.Ordered && blocks.length > 1 && numbers[0] === 1 && blocks.every((b, i) => numbers[i] === i + 1 && isBold(b) && b.children.length && this.blocksOf(b.children).every(isPlain))) {
      return `<ol class="steps">${blocks.map((b) => `<li><h3>${this.inline(b.text, 'bold')}</h3>${nest(b)}</li>`).join('')}</ol>`
    }
    const tag = type === Type.Ordered ? 'ol' : 'ul'
    const start = type === Type.Ordered && numbers[0] !== 1 ? ` start="${numbers[0]}"` : ''
    return `<${tag}${start}>${blocks.map((b, i) => `<li${i && type === Type.Ordered && numbers[i] !== numbers[i - 1]! + 1 ? ` value="${numbers[i]}"` : ''}${b.local.anchor ? ` id="${esc(b.local.anchor)}"` : ''}>${this.inline(b.text)}${nest(b)}</li>`).join('')}</${tag}>`
  }

  private block(b: Block): string {
    const inside = () => this.list(this.blocksOf(b.children))
    if (b.local.data) this.lost.add('图表、表格和数据文件的关联（保留现在的内容）')
    if (isHeading(b.block_type)) {
      const level = Math.min(6, b.block_type - this.top + 2)
      const head = `<h${level}${b.local.anchor ? ` id="${esc(b.local.anchor)}"` : ''}>${this.inline(b.text)}</h${level}>`
      return b.children.length ? `<details${foldedOf(b) ? '' : ' open'}><summary>${this.inline(b.text)}</summary>${inside()}</details>` : head
    }
    switch (b.block_type) {
      case Type.Text: {
        const text = this.inline(b.text)
        if (b.children.length) {
          return foldedOf(b) === undefined ? `<p>${text}</p><div style="padding-left:1.4em">${inside()}</div>` : `<details${foldedOf(b) ? '' : ' open'}><summary>${text}</summary>${inside()}</details>`
        }
        if (!text) return ''
        const { align, background_color } = b.text!.style ?? {}
        const back = background_color ? BACKS[BLOCK_BACKGROUNDS.indexOf(background_color)] : undefined
        const styles = [align === 2 && 'text-align:center', align === 3 && 'text-align:right', back && `padding:8px 14px;${this.tint(back)}`].filter(Boolean)
        return `<p${styles.length ? ` style="${styles.join(';')}"` : ''}>${text}</p>`
      }
      case Type.Code: {
        const [name, highlight] = LANGUAGES[b.text?.style?.language ?? 1] ?? []
        const language = highlight ?? (name === '纯文本' ? '' : name?.toLowerCase())
        return `<pre><code${language ? ` class="language-${esc(language.replace(/\s+/g, '-'))}"` : ''}>${esc(plainText(b.text))}</code></pre>`
      }
      case Type.QuoteContainer: {
        const blocks = this.blocksOf(b.children)
        const source = blocks.length > 1 && isPlain(blocks.at(-1)!) && isGray(blocks.at(-1)!) ? blocks.pop() : undefined
        return `<blockquote>${this.list(blocks)}${source ? `<cite>${this.inline(source.text, 'gray')}</cite>` : ''}</blockquote>`
      }
      case Type.Callout: {
        const { background_color = 0, border_color = 0 } = b.callout!
        const warn = [1, 2, 8, 9].includes(background_color) || [1, 2].includes(border_color)
        return `<aside class="note${warn ? ' warn' : ''}">${inside()}</aside>`
      }
      case Type.Divider:
        return '<hr>'
      case Type.Grid:
        return this.grid(this.blocksOf(b.children))
      case Type.Table:
        return this.table(b)
      case Type.Image:
        return this.image(b)
      case Type.File:
        return this.file(b)
      case Type.Iframe: {
        const { url } = b.iframe!.component
        return `<p><a href="${esc(url)}" data-embed>${esc(new URL(url).hostname)}</a></p>`
      }
      case Type.Board: {
        const { syntax, code } = b.local.diagram!
        if (syntax === 'svg') return `<figure>${this.svg(code)}</figure>`
        if (syntax === 'mermaid') return `<pre class="mermaid">${esc(code)}</pre>`
        this.lost.add('PlantUML 图（显示为代码）')
        return `<pre><code>${esc(code)}</code></pre>`
      }
      case Type.ChatCard:
        return `<p><a href="https://applink.feishu.cn/client/chat/open?openChatId=${encodeURIComponent(b.chat_card!.chat_id)}">打开飞书群</a></p>`
      case Type.Sheet: {
        const sheet = b.local.sheet!
        const results = evaluateSheet(sheet)
        if (results.some((row) => row.some((v) => v !== null))) this.lost.add('电子表格的公式（保留计算结果）')
        return this.rows(sheet.rows.map((row, r) => row.map((cell, c) => {
          const link = typeof cell.value === 'object' && cell.value.type === 'url' ? cell.value.link : undefined
          const text = esc(results[r]![c] ?? cell.text)
          return link ? `<a href="${esc(link)}">${text}</a>` : text
        })), sheet.merges, sheet.headerRows, false)
      }
      case Type.Bitable: {
        const { fields, records } = b.local.base!
        this.lost.add('多维表格的筛选和字段类型')
        return this.rows([fields.map((f) => esc(f.name)), ...records.map((r) => r.map((v, c) => this.field(v, fields[c]!)))], [], 1, false)
      }
    }
    return ''
  }

  /** 每列都是“名称、数字、说明”就还原成关键数字，两列是左右分栏，更多是并列内容 */
  private grid(columns: Block[]): string {
    const lists = columns.map((c) => this.blocksOf(c.children).filter((b) => !(isPlain(b) && !plainText(b.text).trim())))
    const isFact = (list: Block[]) => list.length > 1 && list.length < 4 && list.every(isPlain) && isGray(list[0]!) && isBold(list[1]!) && (!list[2] || isGray(list[2]))
    if (lists.every(isFact)) {
      const plain = (b: Block) => this.inline(b.text, 'plain')
      return `<dl class="facts">${lists.map(([name, value, note]) => `<div><dt>${plain(name!)}</dt><dd>${plain(value!)}</dd>${note ? `<small>${plain(note)}</small>` : ''}</div>`).join('')}</dl>`
    }
    if (lists.length === 2) return `<div class="split">${lists.map((list) => `<div>${this.list(list)}</div>`).join('')}</div>`
    const card = (list: Block[]) => (list[0] && isPlain(list[0]) && isBold(list[0]) ? `<h3>${this.inline(list[0].text, 'bold')}</h3>${this.list(list.slice(1))}` : this.list(list))
    return `<div class="items">${lists.map((list) => `<article>${card(list)}</article>`).join('')}</div>`
  }

  private table(b: Block): string {
    const { row_size, column_size, header_row, header_column } = b.table!.property
    const cells = Array.from({ length: row_size }, (_, r) => Array.from({ length: column_size }, (_, c) => this.blocksOf(this.doc.blocks.get(b.children[r * column_size + c]!)!.children)))
    const merges = b.local.merges ?? []
    // 没有表头的两列，左边是短文字，右边以加粗的一句开头，就是时间线
    if (column_size === 2 && !header_row && !header_column && !merges.length && row_size > 1 && cells.every(([time, event]) => time!.length === 1 && isPlain(time![0]!) && plainText(time![0]!.text).length <= 20 && event![0] && isPlain(event![0]) && isBold(event![0]))) {
      return `<ol class="timeline">${cells.map(([time, event]) => `<li><time>${this.inline(time![0]!.text)}</time><h3>${this.inline(event![0]!.text, 'bold')}</h3>${this.list(event!.slice(1))}</li>`).join('')}</ol>`
    }
    const text = cells.map((row) => row.map((blocks) => (blocks.length === 1 && isPlain(blocks[0]!) ? this.inline(blocks[0]!.text) : this.list(blocks))))
    return this.rows(text, merges, header_row ? 1 : 0, header_column)
  }

  private rows(cells: string[][], merges: Merge[], head: number, headColumn: boolean): string {
    const covered = new Map<string, Merge | null>()
    for (const m of merges) {
      for (let r = m.row; r < m.row + m.rows; r++) for (let c = m.col; c < m.col + m.cols; c++) covered.set(`${r},${c}`, null)
      covered.set(`${m.row},${m.col}`, m)
    }
    const bare = (cell: string) => cell.replace(/<[^>]*>/g, '').trim()
    const numeric = (cells[0] ?? []).map((_, c) => {
      const column = cells.slice(head).map((row) => bare(row[c] ?? '')).filter(Boolean)
      return column.length > 0 && !(headColumn && c === 0) && column.every((v) => toNumber(v.replace(/^[+＋¥$]|%$/g, '')) !== null)
    })
    const row = (line: string[], r: number) => `<tr>${line.map((cell, c) => {
      const at = covered.get(`${r},${c}`)
      if (at === null) return ''
      const tag = r < head || (headColumn && c === 0) ? 'th' : 'td'
      return `<${tag}${at && at.rows > 1 ? ` rowspan="${at.rows}"` : ''}${at && at.cols > 1 ? ` colspan="${at.cols}"` : ''}${numeric[c] ? ' class="num"' : ''}>${cell}</${tag}>`
    }).join('')}</tr>`
    const lines = cells.map(row)
    return `<div class="scroll"><table>${head ? `<thead>${lines.slice(0, head).join('')}</thead>` : ''}<tbody>${lines.slice(head).join('')}</tbody></table></div>`
  }

  private field(value: FieldValue, { kind, currency }: { kind: FieldKind; currency?: string }): string {
    if (value === null || value === '') return ''
    if (Array.isArray(value)) return value.map((v) => `<span class="tag">${esc(v)}</span>`).join(' ')
    if (typeof value === 'object') return `<a href="${esc(value.link)}">${esc(value.text)}</a>`
    switch (kind) {
      case 'select': return `<span class="tag">${esc(value)}</span>`
      case 'checkbox': return value ? '✓' : ''
      case 'date': return formatDate(Number(value), 'yyyy-MM-dd HH:mm', this.timeZone).replace(' 00:00', '')
      case 'progress': return `${Math.round(Number(value) * 100)}%`
      case 'rating': return '★'.repeat(Number(value))
      case 'currency': return esc(Number(value).toLocaleString('zh-CN', { style: 'currency', currency: currency ?? 'CNY' }))
    }
    return esc(value)
  }

  // ───────────────────────── 图和媒体 ─────────────────────────

  private svg(source: string): string {
    // 铺满整张图的底色去掉，露出网页自己的背景
    const bare = source.replace(/^(<svg(?:"[^"]*"|[^>"])*>\s*<rect\b[^>]*\sfill=")var\(--paper\)"/, '$1none"')
    return bare.replace(/var\(\s*--([\w-]+)\s*(?:,[^()]*)?\)/g, (whole, name: string) => {
      const [, kind, n] = name.match(/^(tint|label)-([1-6])$/) ?? []
      // 浅色填充和压在上面的文字都要适应深色的风格
      if (kind) return `color-mix(in srgb,${this.hex(HUES[Number(n) - 1]!)} ${kind === 'tint' ? '20%,var(--bg)' : '65%,var(--ink)'})`
      return COLORS[name] ?? this.palette.colors[name]?.[0] ?? whole
    })
  }

  private image(b: Block): string {
    const { src = '', svg, width } = b.local
    const caption = b.image!.caption?.content ?? ''
    const body = svg ? this.svg(svg) : `<img src="${esc(src)}" alt="${esc(caption)}"${width ? ` width="${width}"` : ''}>`
    return `<figure>${body}${caption ? `<figcaption>${esc(caption)}</figcaption>` : ''}</figure>`
  }

  private file(b: Block): string {
    const src = esc(b.local.src)
    const { name, view_type } = b.file!
    if (view_type === 2 && VIDEO.test(name)) return `<figure><video src="${src}" controls></video></figure>`
    if (view_type === 2 && AUDIO.test(name)) return `<figure><audio src="${src}" controls></audio></figure>`
    return `<p><a href="${src}" download="${esc(name)}">${esc(name)}</a></p>`
  }

  // ───────────────────────── 行内 ─────────────────────────

  /** without 去掉整段共有的样式，因为它已经由版式表达 */
  private inline(body: TextBody | undefined, without: '' | 'gray' | 'bold' | 'plain' = ''): string {
    const elements = body?.elements ?? []
    return elements.map((e) => this.element(e, without, elements.length === 1)).join('')
  }

  private tint = (name: string) => `background:color-mix(in srgb,${this.hex(name.replace(/^(?:light|medium)-/, ''))} ${name.startsWith('light') ? 18 : 34}%,transparent)`
  private hex = (hue: string) => this.palette.colors[hue]?.[0] ?? '#888'

  private element(e: TextElement, without: string, alone: boolean): string {
    const wrap = (body: string, style: TextStyle | undefined) => {
      let out = body
      if (!style) return out
      if (style.inline_code) out = `<code>${out}</code>`
      if (style.strikethrough) out = `<s>${out}</s>`
      if (style.underline) out = `<u>${out}</u>`
      if (style.italic) out = `<em>${out}</em>`
      if (style.bold && without !== 'bold' && without !== 'plain') out = `<strong>${out}</strong>`
      const color = style.text_color === 7 ? 'gray' : HUES[(style.text_color ?? 0) - 1]
      if (color && without !== 'plain' && !(without === 'gray' && color === 'gray')) {
        out = `<span data-color="${color}" style="color:${color === 'gray' ? 'var(--soft)' : `color-mix(in srgb,${this.hex(color)} 72%,var(--ink))`}">${out}</span>`
      }
      const back = BACKS[style.background_color ?? 0]
      if (back) out = `<mark data-color="${back}" style="${this.tint(back)}">${out}</mark>`
      return style.link ? `<a href="${esc(style.link.url)}">${out}</a>` : out
    }
    if (e.text_run) return wrap(esc(e.text_run.content).replace(/\n/g, '<br>'), e.text_run.text_element_style)
    // 带上标记，换回飞书文档时还能认出来
    if (e.mention_user) return wrap(`<span data-mention="user" data-id="${esc(e.mention_user.user_id)}">@${esc(e.mention_user.name)}</span>`, e.mention_user.text_element_style)
    if (e.mention_doc) return `<a href="${esc(e.mention_doc.url)}" data-mention="doc">${esc(e.mention_doc.title)}</a>`
    if (e.reminder) {
      const pattern = e.reminder.is_whole_day ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm'
      const at = formatDate(e.reminder.expire_time, pattern, this.timeZone)
      return `<time datetime="${at}" data-mention="date">${at}</time>`
    }
    if (e.equation) {
      const math = katex.renderToString(e.equation.content, { displayMode: alone, throwOnError: false, strict: false, trust: false, output: 'mathml' })
      return wrap(/<math[\s\S]*<\/math>/.exec(math)?.[0] ?? `<code>${esc(e.equation.content)}</code>`, e.equation.text_element_style)
    }
    return ''
  }
}

/** 没有子内容的普通段落 */
const isPlain = (b: Block) => b.block_type === Type.Text && !b.children.length
const foldedOf = (b: Block) => b.text?.style?.folded
const everyRun = (b: Block, test: (s: TextStyle) => boolean) => {
  const runs = (b.text?.elements ?? []).filter((e) => !e.text_run || e.text_run.content.trim())
  return runs.length > 0 && runs.every((e) => e.text_run && test(e.text_run.text_element_style ?? {}))
}
const isGray = (b: Block) => everyRun(b, (s) => s.text_color === 7)
const isBold = (b: Block) => everyRun(b, (s) => Boolean(s.bold))
