import { serializeOuter } from 'parse5'
import { iframeType } from '../format/embeds.ts'
import { collapse, INLINE, UNTITLED } from '../format/parse.ts'
import { attr, childElements, descendants, type Element, fileNameOf, isBlank, isElement, isLocalRef, isText, kids, type Node, type Source, textContent } from '../format/source.ts'
import { esc } from '../lib/html.ts'

type Kind = 'text' | 'quote' | 'callout' | 'grid' | 'table' | 'code' | 'image' | 'board' | 'file' | 'divider' | 'iframe'

interface Part {
  kind: Kind
  html: string
  /** 容器里的内容。外层放不下这种容器时，拆开只留内容 */
  inner?: Part[]
}

/** 飞书文档的容器各自能直接放什么，与 parse.ts 里的检查一致 */
const FITS: Record<'cell' | 'column' | 'callout' | 'quote', (kind: Kind) => boolean> = {
  cell: (k) => k !== 'table',
  column: (k) => k !== 'grid',
  callout: (k) => k === 'text' || k === 'quote',
  quote: (k) => !['table', 'callout', 'board', 'quote'].includes(k),
}

/** 放不进容器的内容移到容器后面，顺序不变 */
function settle(parts: Part[], container: keyof typeof FITS): { inside: Part[]; after: Part[] } {
  const inside: Part[] = []
  const after: Part[] = []
  for (const part of parts) {
    // 单元格和引用里不能有表格，隔着一层分栏也不行
    const buried = part.kind === 'grid' && (container === 'cell' || container === 'quote') && part.html.includes('<table')
    if (FITS[container](part.kind) && !buried) inside.push(part)
    else if (part.inner && (part.kind !== 'table' || container === 'cell')) {
      const opened = settle(part.inner, container)
      inside.push(...opened.inside)
      after.push(...opened.after)
    } else after.push(part)
  }
  return { inside, after }
}

/** 自由排版的变量对应到飞书文档配色里的变量 */
const COLORS: Record<string, string> = { bg: 'paper', ink: 'ink', soft: 'ink-2', line: 'line', accent: 'ramp-5', 'on-accent': 'paper', panel: 'fill' }
const SKIP = new Set(['script', 'style', 'link', 'meta', 'title', 'template', 'noscript', 'base'])
const CONTROLS = new Set(['select', 'textarea', 'progress', 'meter', 'datalist'])
const EXTRA_INLINE = new Set(['math', 'button', 'data', 'output', 'big', 'ruby', 'rt', 'rp', 'slot'])
/** 一行最多放几列，再多就换行 */
const MAX_COLUMNS = { facts: 4, items: 3 }
/** 并列内容超过这个字数，挤在分栏里不好读，改成依次排列 */
const LONG_ITEM = 160

const join = (parts: Part[]) => parts.map((p) => p.html).join('')
const hasText = (html: string) => html.replace(/<[^>]*>/g, '').trim() !== ''
const squash = (text: string) => collapse(text).trim()
const classes = (el: Element) => new Set((attr(el, 'class') ?? '').split(/\s+/).filter(Boolean))
const css = (el: Element, name: string) => attr(el, 'style')?.match(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i'))?.[1]?.trim()
const isHidden = (el: Element) => attr(el, 'hidden') !== undefined || css(el, 'display') === 'none'
const isHeadingTag = (tag: string) => /^h[1-6]$/.test(tag)
const CJK_EDGE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/

/** 尽量平均地分成几行，不会剩下孤零零的一个 */
function rowsOf<T>(list: T[], max: number): T[][] {
  const rows = Math.ceil(list.length / max)
  let at = 0
  return Array.from({ length: rows }, (_, i) => list.slice(at, (at += Math.ceil((list.length - at) / (rows - i)))))
}

/** 估算文字宽度，单位是字号 */
const textWidth = (text: string) => [...text].reduce((n, c) => n + (c.codePointAt(0)! > 0xff ? 1 : 0.58), 0)

export interface Switched {
  html: string
  /** 没能带过去的内容，给用户看 */
  lost: string[]
}

/** 把自由排版的网页换成飞书文档的写法。预设的版式都有对应的内容，自己写的样式和脚本带不过去 */
export function toFeishu(source: Source, palette: string): Switched {
  const converter = new Converter(source)
  const body = converter.run()
  const head = ['<meta charset="utf-8">', palette && `<meta name="palette" content="${esc(palette)}">`, source.cover && `<meta name="cover" content="${esc(source.cover)}">`, `<title>${esc(converter.title)}</title>`]
  return {
    html: `<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n${head.filter(Boolean).join('\n')}\n</head>\n<body>\n${body}\n</body>\n</html>\n`,
    lost: [...converter.lost],
  }
}

class Converter {
  readonly lost = new Set<string>()
  readonly title: string
  private readonly source: Source
  private readonly titleHeading: Element | undefined
  private readonly shift: number
  private readonly css: string
  /** 作者在 :root 里定义的变量 */
  private readonly variables = new Map<string, string>()
  /** 大于 0 时标题写成加粗的一段，不进目录 */
  private flat = 0
  private gray = false
  /** 整块内容包在链接里 */
  private around = ''
  /** 还没有落到标题上的 id */
  private pending: string[] = []
  private readonly anchors = new Map<string, string>()

  constructor(source: Source) {
    this.source = source
    const all = [...descendants(source.root)]
    this.css = all.filter((e) => e.tagName === 'style').map(textContent).join('\n')
    for (const [, body] of this.css.matchAll(/(?::root|\bhtml|\bbody)[^{}]*\{([^{}]*)\}/g)) {
      for (const [, name, value] of body!.matchAll(/--([\w-]+)\s*:\s*([^;]+)/g)) this.variables.set(name!, value!.trim())
    }
    const headings = [...descendants(source.body)].filter((e) => isHeadingTag(e.tagName))
    const mains = headings.filter((e) => e.tagName === 'h1')
    const inCover = (el: Element) => { for (let p = el.parentNode; p && 'tagName' in p; p = p.parentNode) if (p.tagName === 'header') return true; return false }
    this.titleHeading = mains.length === 1 || (mains[0] && (inCover(mains[0]) || this.plain(mains[0]) === source.title)) ? mains[0] : undefined
    this.title = source.title || (this.titleHeading && this.plain(this.titleHeading)) || UNTITLED
    const levels = headings.filter((e) => e !== this.titleHeading).map((e) => Number(e.tagName[1]))
    this.shift = levels.length ? Math.min(...levels) - 1 : 0
    if (this.css.trim() || all.some((e) => e.tagName === 'link' && /stylesheet/i.test(attr(e, 'rel') ?? ''))) this.lost.add('自己写的样式')
    if (/url\(/.test(this.css) || all.some((e) => /url\(/.test(attr(e, 'style') ?? ''))) this.lost.add('背景图片')
    if (all.some((e) => e.tagName === 'script' && !/json/.test(attr(e, 'type') ?? ''))) this.lost.add('脚本和交互效果')
  }

  run(): string {
    const parts = this.flow(this.source.body.childNodes)
    // 指向区块的链接改为指向区块里的第一个标题；没有目标的只留文字
    return parts.map((p) => p.html).join('\n').replace(/<a href="#([^"]*)">([\s\S]*?)<\/a>/g, (_, id: string, text: string) => {
      const target = this.anchors.get(id)
      return target ? `<a href="#${target}">${text}</a>` : text
    })
  }

  /** 标题里的换行只是为了排版 */
  private plain(el: Element): string {
    const read = (node: Node): string => (isText(node) ? node.value : isElement(node) ? (node.tagName === 'br' ? '\n' : node.childNodes.map(read).join('')) : '')
    return squash(read(el).replace(/(\S?)\s*\n\s*(\S?)/g, (_, a: string, b: string) => (CJK_EDGE.test(a) && CJK_EDGE.test(b) ? a + b : `${a} ${b}`)))
  }

  private with<T>(patch: { flat?: boolean; gray?: boolean; around?: string }, run: () => T): T {
    const before = { flat: this.flat, gray: this.gray, around: this.around }
    if (patch.flat) this.flat++
    if (patch.gray) this.gray = true
    if (patch.around) this.around = patch.around
    const result = run()
    Object.assign(this, before)
    return result
  }

  // ───────────────────────── 块 ─────────────────────────

  private isInline(node: Node): boolean {
    if (!isElement(node)) return true
    if (node.tagName === 'math') return true
    if (node.tagName === 'svg') return isIcon(node)
    if (node.tagName === 'a' && (attr(node, 'data-embed') !== undefined || (attr(node, 'download') !== undefined && isLocalRef(attr(node, 'href')?.trim() ?? '')))) return false
    return (INLINE.has(node.tagName) || EXTRA_INLINE.has(node.tagName)) && node.childNodes.every((n) => this.isInline(n))
  }

  private flow(nodes: Node[]): Part[] {
    const out: Part[] = []
    let run: Node[] = []
    const flush = () => {
      out.push(...this.paragraph(this.inline(run)))
      run = []
    }
    for (const node of nodes) {
      if (node.nodeName === '#comment' || (isElement(node) && (SKIP.has(node.tagName) || isHidden(node)))) continue
      if (this.isInline(node)) run.push(node)
      else {
        flush()
        out.push(...this.block(node as Element))
      }
    }
    flush()
    return out
  }

  private paragraph(html: string, attrs = ''): Part[] {
    let text = html.trim().replace(/^(?:<br>)+|(?:<br>)+$/g, '')
    if (!hasText(text)) return []
    if (this.around && !text.includes('<a ')) text = `<a href="${esc(this.around)}">${text}</a>`
    if (this.gray) text = `<span text-color="gray">${text}</span>`
    return [{ kind: 'text', html: `<p${attrs}>${text}</p>` }]
  }

  private block(el: Element): Part[] {
    const tag = el.tagName
    const has = classes(el)
    if (isHeadingTag(tag)) return this.heading(el)
    const id = attr(el, 'id')
    if (id) this.pending.push(id)
    const list = childElements(el).filter((c) => !isHidden(c) && !SKIP.has(c.tagName))

    if (has.has('cover-image') && this.source.cover) return []
    if (has.has('facts')) return this.facts(el)
    if (has.has('items')) return this.items(list)
    if (has.has('steps')) return [this.steps(el, list)]
    if (has.has('timeline') && list.every((li) => childElements(li).some((c) => c.tagName === 'time'))) return this.timeline(list)
    if (has.has('bars') && list.length) return [this.bars(list)]
    if (has.has('split') && list.length > 1 && list.length <= 5) return this.grid(list.map((c) => this.flow([c])))
    if (has.has('actions')) return this.actions(el)
    if (has.has('note') || tag === 'aside') return this.note(el, has.has('warn'))
    if (has.has('label') || has.has('byline')) return this.with({ gray: true }, () => this.flow(el.childNodes))

    switch (tag) {
      case 'p': {
        const align = (attr(el, 'align') ?? css(el, 'text-align') ?? '').toLowerCase()
        return el.childNodes.every((n) => this.isInline(n)) ? this.paragraph(this.inline(el.childNodes), /^(center|right)$/.test(align) ? ` align="${align}"` : '') : this.flow(el.childNodes)
      }
      case 'a': {
        const href = attr(el, 'href')?.trim() ?? ''
        if (attr(el, 'data-embed') !== undefined) return [{ kind: 'iframe', html: `<iframe src="${esc(href)}"></iframe>` }]
        if (attr(el, 'download') !== undefined && isLocalRef(href)) return [{ kind: 'file', html: `<file src="${esc(href)}" name="${esc(squash(textContent(el)) || fileNameOf(href))}"></file>` }]
        return this.with({ around: usable(href) ? href : '' }, () => this.flow(el.childNodes))
      }
      case 'ul':
      case 'ol':
        return this.list(el, list)
      case 'li':
        return [{ kind: 'text', html: `<ul>${this.item(el)}</ul>` }]
      case 'dl':
        return list.flatMap((c) => (c.tagName === 'dt' ? this.paragraph(`<strong>${this.inline(c.childNodes)}</strong>`) : this.flow(c.childNodes)))
      case 'blockquote': {
        const parts = this.flow(el.childNodes)
        return this.wrap('quote', parts, (inside) => `<blockquote>${inside}</blockquote>`)
      }
      case 'details': {
        const summary = list.find((c) => c.tagName === 'summary')
        const head = summary ? this.inline(summary.childNodes).trim() : ''
        const body = this.flow(el.childNodes.filter((n) => n !== summary))
        if (!hasText(head)) return body
        return [{ kind: 'text', html: `<details${attr(el, 'open') === undefined ? '' : ' open'}><summary>${head}</summary>${join(body)}</details>` }]
      }
      case 'pre':
        return this.code(el)
      case 'table':
        return this.table(el)
      case 'figure':
        return this.figure(el)
      case 'img':
        return this.image(el)
      case 'picture':
        return this.flow(list.filter((c) => c.tagName === 'img'))
      case 'svg':
        return isIcon(el) ? [] : [this.svg(el)]
      case 'hr':
        return [{ kind: 'divider', html: '<hr>' }]
      case 'video':
      case 'audio':
        return this.media(el)
      case 'iframe': {
        const src = attr(el, 'src')?.trim() ?? ''
        if (!/^https?:\/\//i.test(src) || !URL.canParse(src)) return this.lose('内嵌的网页')
        return iframeType(src) ? [{ kind: 'iframe', html: `<iframe src="${esc(src)}"></iframe>` }] : this.paragraph(`<a href="${esc(src)}">${esc(squash(attr(el, 'title') ?? '') || src)}</a>`)
      }
      case 'canvas':
        return this.lose('画布上的图')
      case 'object':
      case 'embed':
        return this.lose('内嵌的网页')
      case 'nav': {
        // 飞书文档自己有目录
        const links = [...descendants(el)].filter((e) => e.tagName === 'a')
        return links.length && links.every((a) => attr(a, 'href')?.startsWith('#')) ? [] : this.flow(el.childNodes)
      }
      case 'footer':
        if (el.parentNode === this.source.body) {
          const parts = this.with({ gray: true }, () => this.flow(el.childNodes))
          return parts.length ? [{ kind: 'divider', html: '<hr>' }, ...parts] : []
        }
        return this.flow(el.childNodes)
    }
    if (CONTROLS.has(tag) || tag === 'input') return this.lose('表单')
    return this.flow(el.childNodes)
  }

  private lose(what: string): Part[] {
    this.lost.add(what)
    return []
  }

  private wrap(kind: 'callout' | 'quote', parts: Part[], render: (inside: string) => string): Part[] {
    const { inside, after } = settle(parts, kind)
    return inside.length ? [{ kind, html: render(join(inside)), inner: inside }, ...after] : after
  }

  private grid(columns: Part[][]): Part[] {
    const settled = columns.filter((c) => c.length).map((c) => settle(c, 'column'))
    const after = settled.flatMap((c) => c.after)
    const full = settled.map((c) => c.inside).filter((c) => c.length)
    if (full.length < 2) return [...full.flat(), ...after]
    return [{ kind: 'grid', html: `<grid>${full.map((c) => `<column>${join(c)}</column>`).join('')}</grid>`, inner: full.flat() }, ...after]
  }

  private heading(el: Element): Part[] {
    const own = attr(el, 'id')
    const text = this.plain(el)
    if (el === this.titleHeading) {
      if (text === squash(this.title)) return []
      return this.paragraph(`<strong>${esc(text)}</strong>`)
    }
    // 标题里有强调等样式时保留，换行去掉
    const inner = childElements(el).some((c) => c.tagName === 'br') || !this.isInline({ ...el, tagName: 'span' } as Element) ? esc(text) : this.inline(el.childNodes).trim()
    if (!hasText(inner)) return []
    if (this.flat) return this.paragraph(`<strong>${inner}</strong>`)
    const id = own ?? this.pending[0]
    if (id) for (const name of [id, ...this.pending]) this.anchors.set(esc(name), esc(id))
    this.pending = []
    const level = Math.max(1, Number(el.tagName[1]) - this.shift)
    const linked = this.around ? `<a href="${esc(this.around)}">${inner}</a>` : inner
    return [{ kind: 'text', html: `<h${level}${id ? ` id="${esc(id)}"` : ''}>${linked}</h${level}>` }]
  }

  // ───────────────────────── 预设的版式 ─────────────────────────

  /** 关键数字：一列一个，名称、数字、补充说明各占一行 */
  private facts(el: Element): Part[] {
    const groups: Node[][] = []
    for (const child of kids(el)) {
      if (isBlank(child)) continue
      const tag = isElement(child) ? child.tagName : ''
      if ((tag === 'dd' || tag === 'small') && groups.length) groups.at(-1)!.push(child)
      else groups.push(isElement(child) && tag !== 'dt' && !this.isInline(child) ? kids(child) : [child])
    }
    const columns = groups.map((nodes) => {
      const parts = nodes.filter(isElement)
      const name = parts.filter((p) => p.tagName === 'dt')
      const value = parts.filter((p) => p.tagName === 'dd' && this.isInline({ ...p, tagName: 'span' } as Element))
      if (!name.length && !value.length) return this.with({ flat: true }, () => this.flow(nodes))
      const notes = [...value.flatMap(childElements), ...parts].filter((p) => p.tagName === 'small')
      const rest = nodes.filter((n) => ![...name, ...value, ...notes].includes(n as Element))
      const small = (list: Element[]) => this.with({ gray: true }, () => list.flatMap((p) => this.paragraph(this.inline(p.childNodes))))
      return [
        ...small(name),
        ...value.flatMap((v) => this.paragraph(`<strong><span text-color="blue">${this.inline(v.childNodes.filter((n) => !notes.includes(n as Element))).trim()}</span></strong>`)),
        ...small(notes),
        ...this.with({ flat: true }, () => this.flow(rest)),
      ]
    })
    return rowsOf(columns.filter((c) => c.length), MAX_COLUMNS.facts).flatMap((row) => this.grid(row))
  }

  private items(list: Element[]): Part[] {
    if (list.length < 2 || list.some((c) => squash(textContent(c)).length > LONG_ITEM)) return list.flatMap((c) => this.flow([c]))
    const columns = this.with({ flat: true }, () => list.map((c) => this.flow(this.isInline(c) || c.tagName === 'li' ? c.childNodes : [c])))
    return rowsOf(columns, MAX_COLUMNS.items).flatMap((row) => this.grid(row))
  }

  private steps(el: Element, list: Element[]): Part {
    const start = attr(el, 'start')
    return { kind: 'text', html: `<ol${start ? ` start="${esc(start)}"` : ''}>${this.with({ flat: true }, () => list.map((li) => this.item(li)).join(''))}</ol>` }
  }

  /** 时间线：左边一列时间，右边是事情 */
  private timeline(list: Element[]): Part[] {
    const cells = this.with({ flat: true }, () => list.map((li) => {
      const time = childElements(li).find((c) => c.tagName === 'time')!
      return [this.inline(time.childNodes).trim(), settle(this.flow(li.childNodes.filter((n) => n !== time)), 'cell').inside] as const
    }))
    const rows = cells.map(([time, parts]) => `<tr><td>${time}</td><td>${join(parts)}</td></tr>`)
    return [{ kind: 'table', html: `<table><colgroup><col width="140"><col width="680"></colgroup>${rows.join('')}</table>`, inner: cells.flatMap(([time, parts]) => [...this.paragraph(`<strong>${time}</strong>`), ...parts]) }]
  }

  /** 条形图画成 SVG，颜色跟随飞书文档的配色 */
  private bars(list: Element[]): Part {
    const rows = list.map((li) => {
      const value = [...descendants(li)].find((e) => e.tagName === 'b' || e.tagName === 'strong')
      const label = squash(textContent(li).replace(value ? textContent(value) : '', ''))
      return { label, value: value ? squash(textContent(value)) : '', share: Math.min(100, Math.max(0, Number.parseFloat(css(li, '--v') ?? '0') || 0)) }
    })
    const [size, step, width] = [15, 40, 820]
    const left = Math.min(320, Math.max(...rows.map((r) => textWidth(r.label))) * size + 20)
    const right = Math.min(200, Math.max(...rows.map((r) => textWidth(r.value))) * size + 20)
    const height = rows.length * step + 16
    const body = rows.map(({ label, value, share }, i) => {
      const middle = 8 + i * step + step / 2
      const fitted = label && left === 320 && textWidth(label) * size > 300 ? ' textLength="300" lengthAdjust="spacingAndGlyphs"' : ''
      return `<text x="0" y="${middle + 5}"${fitted}>${esc(label)}</text><rect x="${left.toFixed(1)}" y="${middle - 11}" width="${Math.max(2, ((width - left - right) * share) / 100).toFixed(1)}" height="22" fill="var(--ramp-4)"/><text x="${width}" y="${middle + 5}" text-anchor="end" font-weight="700">${esc(value)}</text>`
    })
    return { kind: 'image', html: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" font-family="sans-serif" font-size="${size}" fill="var(--ink)"><rect width="${width}" height="${height}" fill="var(--paper)"/>${body.join('')}</svg>` }
  }

  private actions(el: Element): Part[] {
    const links = childElements(el).map((c) => this.inline([c]).trim()).filter(hasText)
    return links.length ? this.paragraph(links.join('　')) : this.paragraph(this.inline(el.childNodes))
  }

  private note(el: Element, warn: boolean): Part[] {
    const parts = this.with({ flat: true }, () => this.flow(el.childNodes))
    const look = warn ? 'emoji="❗" background-color="light-red" border-color="red"' : 'emoji="💡" background-color="light-blue" border-color="blue"'
    return this.wrap('callout', parts, (inside) => `<callout ${look}>${inside}</callout>`)
  }

  // ───────────────────────── 列表、表格 ─────────────────────────

  private list(el: Element, list: Element[]): Part[] {
    if (!list.length) return []
    const start = attr(el, 'start')
    // 不写在 <li> 里的子列表，接在上一项里
    const items: string[] = []
    for (const child of list) {
      if (child.tagName === 'li') items.push(this.item(child))
      else {
        const extra = join(this.flow([child]))
        if (items.length) items.push(items.pop()!.replace(/<\/li>$/, `${extra}</li>`))
        else items.push(`<li>${extra}</li>`)
      }
    }
    return [{ kind: 'text', html: `<${el.tagName}${start && el.tagName === 'ol' ? ` start="${esc(start)}"` : ''}>${items.join('')}</${el.tagName}>` }]
  }

  private item(li: Element): string {
    const nodes = kids(li).filter((n) => !(isElement(n) && (SKIP.has(n.tagName) || isHidden(n))))
    const first = nodes.find((n) => !isBlank(n))
    const box = isElement(first) && first.tagName === 'input' && attr(first, 'type') === 'checkbox' ? first : undefined
    const at = nodes.findIndex((n) => !this.isInline(n))
    const own = this.inline((at < 0 ? nodes : nodes.slice(0, at)).filter((n) => n !== box)).trim()
    const rest = at < 0 ? '' : join(this.with({ flat: true }, () => this.flow(nodes.slice(at))))
    const value = attr(li, 'value')
    const lead = this.around && own ? `<a href="${esc(this.around)}">${own}</a>` : own
    return `<li${value && /^\d+$/.test(value) ? ` value="${value}"` : ''}>${box ? `<input type="checkbox"${attr(box, 'checked') === undefined ? '' : ' checked'}>` : ''}${lead}${rest}</li>`
  }

  private table(el: Element): Part[] {
    const mine = (e: Element) => { let p = e.parentNode; while (p && 'tagName' in p && p.tagName !== 'table') p = p.parentNode; return p === el }
    const rows = [...descendants(el)].filter((e) => e.tagName === 'tr' && mine(e) && !isHidden(e))
    const inner: Part[] = []
    const cellsOf = (tr: Element) => childElements(tr).filter((c) => c.tagName === 'td' || c.tagName === 'th')
    // 普通表格一次最多写入约 490 个单元格，更大的用电子表格
    const large = rows.reduce((n, tr) => n + cellsOf(tr).length, 0) > 480
    const body = this.with({ flat: true }, () => rows.map((tr) => {
      const heading = isElement(tr.parentNode as Node) && (tr.parentNode as Element).tagName === 'thead'
      const total = classes(tr).has('total')
      const cells = cellsOf(tr).map((cell) => {
        const tag = heading ? 'th' : cell.tagName
        const spans = ['rowspan', 'colspan'].map((name) => { const n = Number(attr(cell, name)); return n > 1 ? ` ${name}="${n}"` : '' }).join('')
        if (large) return `<${tag}${spans}>${esc(squash(textContent(cell)))}</${tag}>`
        const right = classes(cell).has('num') || (attr(cell, 'align') ?? css(cell, 'text-align')) === 'right'
        if (cell.childNodes.every((n) => this.isInline(n))) {
          const text = this.inline(cell.childNodes).trim()
          const strong = total && hasText(text) ? `<strong>${text}</strong>` : text
          inner.push(...this.paragraph(strong))
          return `<${tag}${spans}>${right && hasText(text) ? `<p align="right">${strong}</p>` : strong}</${tag}>`
        }
        const { inside } = settle(this.flow(cell.childNodes), 'cell')
        inner.push(...inside)
        return `<${tag}${spans}>${join(inside)}</${tag}>`
      })
      return cells.length ? `<tr>${cells.join('')}</tr>` : ''
    }).filter(Boolean))
    if (!body.length) return []
    const caption = childElements(el).find((c) => c.tagName === 'caption')
    return [...(caption ? this.paragraph(`<strong>${this.inline(caption.childNodes).trim()}</strong>`) : []), { kind: 'table', html: `<table${large ? ' type="sheet"' : ''}>${body.join('')}</table>`, inner }]
  }

  // ───────────────────────── 代码、图和媒体 ─────────────────────────

  private code(el: Element): Part[] {
    const code = childElements(el).length === 1 && childElements(el)[0]!.tagName === 'code' ? childElements(el)[0]! : el
    const text = textContent(code).replace(/^\r?\n/, '').replace(/\s+$/, '')
    if (!text.trim()) return []
    const names = `${attr(el, 'class') ?? ''} ${attr(code, 'class') ?? ''}`
    if (/\bmermaid\b/.test(names)) return [{ kind: 'board', html: `<whiteboard type="mermaid">${esc(text)}</whiteboard>` }]
    if (/^\s*@start\w+/.test(text)) return [{ kind: 'board', html: `<whiteboard type="plantuml">${esc(text)}</whiteboard>` }]
    const language = names.match(/\b(?:language|lang)-([\w+#-]+)/)?.[1]
    return [{ kind: 'code', html: `<pre${language ? ` lang="${esc(language)}"` : ''}><code>${esc(text)}</code></pre>` }]
  }

  private figure(el: Element): Part[] {
    const caption = childElements(el).find((c) => c.tagName === 'figcaption')
    const parts = this.flow(el.childNodes.filter((n) => n !== caption))
    const text = caption ? this.plain(caption) : ''
    if (!text) return parts
    const at = parts.findIndex((p) => p.kind === 'image')
    if (parts.filter((p) => p.kind === 'image').length === 1) {
      parts[at] = { kind: 'image', html: `<figure>${parts[at]!.html}<figcaption>${esc(text)}</figcaption></figure>` }
      return parts
    }
    return [...parts, ...this.with({ gray: true }, () => this.paragraph(this.inline(caption!.childNodes), ' align="center"'))]
  }

  private image(el: Element): Part[] {
    const src = attr(el, 'src')?.trim() ?? ''
    if (!src || !(isLocalRef(src) || /^(?:https?:|data:image\/)/i.test(src))) return []
    const width = Number.parseInt(attr(el, 'width') ?? css(el, 'width')?.match(/^(\d+)px$/)?.[1] ?? '', 10)
    return [{ kind: 'image', html: `<img src="${esc(src)}"${width > 0 && !/%/.test(attr(el, 'width') ?? '') ? ` width="${width}"` : ''}>` }]
  }

  private media(el: Element): Part[] {
    const src = [el, ...childElements(el)].map((e) => attr(e, 'src')?.trim()).find(Boolean) ?? ''
    if (isLocalRef(src)) return [{ kind: 'file', html: `<file src="${esc(src)}" view="preview"></file>` }]
    if (/^https?:/i.test(src)) return this.paragraph(`<a href="${esc(src)}">${esc(fileNameOf(src) || src)}</a>`)
    return this.lose(el.tagName === 'video' ? '视频' : '音频')
  }

  /** SVG 在飞书文档里是一张图片，读不到网页的样式：变量换成配色里的变量，用到的样式写进图里，再画上底色 */
  private svg(el: Element): Part {
    const used = new Set([...descendants(el), el].flatMap((e) => [...classes(e)]))
    const rules: string[] = []
    if (used.size) {
      for (const [, selectors, body] of this.css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}@;]+)\{([^{}]*)\}/g)) {
        // 从图里用到的第一个类开始截取，前面的祖先在图片里不存在
        const kept = selectors!.split(',').flatMap((s) => {
          const at = [...s.matchAll(/\.([\w-]+)/g)].find((m) => used.has(m[1]!))?.index
          return at === undefined ? [] : [s.slice(at).trim()]
        })
        if (kept.length) rules.push(`${kept.join(',')}{${body!.trim()}}`)
      }
    }
    const [x, y, w, h] = (attr(el, 'viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
    const area = [x, y, w, h].every(Number.isFinite) ? `x="${x}" y="${y}" width="${w}" height="${h}"` : 'width="100%" height="100%"'
    const paint = (text: string, depth = 0): string => text.replace(/var\(\s*--([\w-]+)\s*(?:,\s*([^()]*))?\)/g, (_, name: string, fallback?: string) => {
      const own = this.variables.get(name)
      if (own && depth < 5) return paint(own, depth + 1)
      if (/^ramp-[1-6]$/.test(name)) return `var(--${name})`
      return COLORS[name] ? `var(--${COLORS[name]})` : (fallback?.trim() || 'var(--ink)')
    })
    // 随强调色深浅变化的颜色对应到单色渐变，其他混合色取主要的那个。作为图片插入时不能用 color-mix
    const mix = (text: string) => text.replace(/color-mix\(in [\w-]+,\s*((?:var\([^()]*\)|[^(),])+?)(?:\s+(\d+)%)?\s*,[^()]*(?:\([^()]*\)[^()]*)*\)/g, (_, color: string, share = '100') =>
      /--accent\b/.test(color) && !this.variables.has('accent') ? `var(--ramp-${Math.min(6, Math.max(1, Math.round(Number(share) / 17)))})` : color)
    const markup = mix(serializeOuter(el)).replace(/\sfont-family="[^"]*(?:inherit|var\()[^"]*"/g, '')
    const [open] = markup.match(/^<svg(?:"[^"]*"|[^>"])*>/)!
    const attrs = open.slice(4, -1).replace(/\s(?:style|xmlns|width|height)="[^"]*"/g, '')
    const fill = /\sfill="/.test(attrs) ? '' : ' fill="var(--ink)"'
    const font = /\sfont-family="/.test(attrs) ? '' : ' font-family="sans-serif"'
    const style = rules.length ? `<style>${rules.join('')}</style>` : ''
    return { kind: 'image', html: paint(`<svg xmlns="http://www.w3.org/2000/svg"${attrs}${font}${fill}>${style}<rect ${area} fill="var(--bg)"/>${markup.slice(open.length)}`).replace(/currentColor/gi, 'var(--ink)') }
  }

  // ───────────────────────── 行内 ─────────────────────────

  private inline(nodes: Node[]): string {
    return nodes.map((n) => this.piece(n)).join('')
  }

  private piece(node: Node): string {
    if (isText(node)) return esc(collapse(node.value))
    if (!isElement(node) || SKIP.has(node.tagName) || isHidden(node)) return ''
    const inner = () => this.inline(node.childNodes)
    const as = (tag: string, attrs = '') => {
      const text = inner()
      return hasText(text) ? `<${tag}${attrs}>${text}</${tag}>` : text
    }
    const mention = attr(node, 'data-mention')
    if (mention === 'user') return `<cite type="user" user-id="${esc(attr(node, 'data-id'))}">${esc(squash(textContent(node)).replace(/^@/, ''))}</cite>`
    if (mention === 'doc') return `<cite type="doc" href="${esc(attr(node, 'href'))}">${esc(squash(textContent(node)))}</cite>`
    if (mention === 'date') return `<time datetime="${esc(attr(node, 'datetime'))}">${esc(squash(textContent(node)))}</time>`
    const color = attr(node, 'data-color')
    switch (node.tagName) {
      case 'br': return '<br>'
      case 'b': case 'strong': return as('strong')
      case 'i': case 'em': case 'dfn': return as('em')
      case 'u': case 'ins': return as('u')
      case 's': case 'del': case 'strike': return as('del')
      case 'code': case 'kbd': case 'samp': case 'tt': return as('code')
      case 'q': return `“${inner()}”`
      case 'cite': return as('span', ' text-color="gray"')
      case 'mark': return as('span', ` background-color="${esc(color ?? 'light-yellow')}"`)
      case 'sup': case 'sub': {
        const text = squash(textContent(node))
        return /^[\w+\-.,()]+$/.test(text) ? `<latex>${node.tagName === 'sup' ? '^' : '_'}{${text}}</latex>` : inner()
      }
      case 'math': {
        const tex = [...descendants(node)].find((e) => e.tagName === 'annotation' && /tex/i.test(attr(e, 'encoding') ?? ''))
        return tex ? `<latex>${esc(textContent(tex).trim())}</latex>` : esc(squash(textContent(node)))
      }
      case 'a': {
        const href = attr(node, 'href')?.trim() ?? ''
        return usable(href) ? as('a', ` href="${esc(href)}"`) : inner()
      }
      case 'input':
        if (attr(node, 'type') === 'checkbox') return attr(node, 'checked') === undefined ? '☐ ' : '☑ '
        this.lost.add('表单')
        return ''
      case 'svg': case 'img': return ''
      case 'span':
        if (classes(node).has('tag')) return as('span', ' background-color="light-blue"')
        if (color) return as('span', ` text-color="${esc(color)}"`)
    }
    if (CONTROLS.has(node.tagName)) {
      this.lost.add('表单')
      return ''
    }
    return inner()
  }
}

const usable = (href: string) => /^#./.test(href) || (/^(?:https?|mailto|tel|feishu|lark):/i.test(href) && URL.canParse(href))

/** 装饰用的小图标，不算内容 */
function isIcon(el: Element): boolean {
  const sizes = [attr(el, 'width'), attr(el, 'height')].map((v) => Number.parseFloat(v ?? ''))
  const [, , w, h] = (attr(el, 'viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  const side = Math.max(...sizes.map((v) => v || 0)) || Math.max(w || 0, h || 0)
  return side > 0 && side <= 48
}
