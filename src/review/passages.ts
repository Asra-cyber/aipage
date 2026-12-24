import { attr, type Element, fileNameOf, isElement, isText, lineOf, type Node, type Source, textContent } from '../format/source.ts'
import type { Unit } from '../lib/align.ts'

/** 源码里的一段：一个段落、一条列表、一个单元格，或一张图。飞书文档和自由排版用同一套划分 */
export interface Passage {
  kind: 'text' | 'media'
  /** 页面上能选中的文字，已去掉空白，用来比较 */
  text: string
  /** 同样的文字，保留词之间的空格，用来显示 */
  plain: string
  label: string
  /** 在源码里的起止位置 */
  start: number
  end: number
  line: number
  endLine: number
}

export interface Passages {
  source: string
  list: Passage[]
  /** 可以整块评论的内容：图、表格等，[行号, 起, 止] */
  blocks: { line: number; first: number; last: number; label: string }[]
}

/** 网页上圈中的内容。nth、total 是这段文字在全文里第几次出现、共出现几次 */
export interface Pick {
  quote: string
  line: number
  endLine: number
  nth: number
  total: number
  /** 圈中的是整张图或整个表格，nth 是同一行里的第几个 */
  block: boolean
}

const BLOCKS = new Set([
  'address', 'article', 'aside', 'blockquote', 'callout', 'center', 'checkbox', 'column', 'dd', 'details', 'dialog', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form',
  'grid', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'h8', 'h9', 'header', 'hgroup', 'hr', 'li', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th',
  'thead', 'tr', 'ul', 'caption',
])
const MEDIA: Record<string, string> = {
  img: '图片', image: '图片', picture: '图片', svg: '图', canvas: '图', whiteboard: '图', video: '视频', audio: '音频', iframe: '内嵌网页', file: '附件', source: '附件', object: '附件', embed: '附件', 'chat-card': '群名片', chat_card: '群名片', chart: '图',
}
const SKIP = new Set(['script', 'style', 'template', 'noscript', 'head', 'col', 'colgroup'])

/** 比较时忽略空白：源码的换行和网页上的不一样 */
export const squash = (text: string) => text.replace(/[\s\u200b-\u200d\ufeff]+/g, '')

export function passagesOf(source: Source): Passages {
  const list: Passage[] = []
  const blocks: Passages['blocks'] = []
  const known = new Map<Element, boolean>()
  const isMedia = (el: Element) => el.tagName in MEDIA || (el.tagName === 'table' && attr(el, 'data') !== undefined) || (el.tagName === 'pre' && /\bmermaid\b/.test(attr(el, 'class') ?? ''))
  const hasBlocks = (el: Element): boolean => {
    let value = known.get(el)
    if (value === undefined) {
      value = el.childNodes.some((n) => isElement(n) && !isMedia(n) && (BLOCKS.has(n.tagName) || hasBlocks(n)))
      known.set(el, value)
    }
    return value
  }
  const lineAt = (node: Node, end = false) => (node.sourceCodeLocation && (end ? node.sourceCodeLocation.endLine : node.sourceCodeLocation.startLine)) || 0

  const add = (kind: Passage['kind'], text: string, label: string, first: Node, last: Node, line = lineAt(first)) => {
    const [from, to] = [first.sourceCodeLocation, last.sourceCodeLocation]
    if (!from || !to) return
    list.push({ kind, text: squash(text), plain: text.replace(/\s+/g, ' ').trim(), label, start: from.startOffset, end: to.endOffset, line, endLine: Math.max(line, lineAt(last, true)) })
  }

  const media = (el: Element) => {
    const inner = el.tagName === 'img' || el.tagName === 'iframe' || el.tagName === 'video' || el.tagName === 'audio' ? '' : textContent(el).trim()
    const ref = attr(el, 'data') ?? attr(el, 'src') ?? attr(el, 'path') ?? attr(el, 'href') ?? ''
    const name = attr(el, 'alt') || attr(el, 'aria-label') || attr(el, 'title') || (/^data:/.test(ref) ? '' : fileNameOf(ref))
    const kind = el.tagName === 'table' ? '表格' : (MEDIA[el.tagName] ?? '图')
    const label = name ? `${kind}：${name.trim().slice(0, 60)}` : kind
    add('media', inner, label, el, el)
    blocks.push({ line: lineOf(el), first: list.length - 1, last: list.length - 1, label })
  }

  const visible = (node: Node): string => {
    if (isText(node)) return node.value
    if (!isElement(node) || SKIP.has(node.tagName) || isMedia(node)) return ''
    return node.childNodes.map(visible).join('')
  }
  const inside = (nodes: Node[]) => {
    for (const n of nodes) {
      if (!isElement(n) || SKIP.has(n.tagName)) continue
      if (isMedia(n)) media(n)
      else inside(n.childNodes)
    }
  }

  const walk = (el: Element) => {
    let run: Node[] = []
    let opening = true
    const flush = (whole: boolean) => {
      const nodes = run
      run = []
      const words = nodes.filter((n) => squash(visible(n)))
      if (words.length) {
        // 整个标签只有这一段时，连标签一起算进来，AI 看到的源码才完整
        const line = opening ? lineOf(el) || lineAt(words[0]!) : lineAt(words[0]!)
        if (whole && el.sourceCodeLocation && el !== source.body) add('text', words.map(visible).join(''), '', el, el)
        else add('text', words.map(visible).join(''), '', words[0]!, words.at(-1)!, el === source.body ? undefined : line)
      }
      inside(nodes)
      if (words.length) opening = false
    }
    let split = false
    for (const node of el.childNodes) {
      if (isElement(node) && SKIP.has(node.tagName)) continue
      if (isElement(node) && !isMedia(node) && (BLOCKS.has(node.tagName) || hasBlocks(node))) {
        flush(false)
        split = true
        const first = list.length
        walk(node)
        if (node.tagName === 'table' && list.length > first) blocks.push({ line: lineOf(node), first, last: list.length - 1, label: '表格' })
      } else run.push(node)
    }
    flush(!split)
  }

  if (source.mode === 'feishu' && source.title) {
    const title = source.head.childNodes.find((n): n is Element => isElement(n) && n.tagName === 'title')
    if (title) add('text', source.title, '标题', title, title)
  }
  walk(source.body)
  // 表格里的图跟着表格一起选中，和网页上一致
  blocks.sort((a, b) => a.first - b.first || b.last - a.last)
  let covered = -1
  const outer = blocks.filter((b) => b.last > covered && (covered = b.last, true))
  return { source: source.html, list, blocks: outer }
}

/** 比对新旧版本时用：图片看源码，文字只看内容 */
export const unitsOf = ({ list, source }: Passages): Unit[] =>
  list.map((p) => (p.kind === 'media' ? { kind: 'media', text: source.slice(p.start, p.end) } : { kind: 'text', text: p.text }))

/** quote 在全文里出现的位置，每处给出所在的段落 */
export function occurrences({ list }: Passages, quote: string): [first: number, last: number][] {
  const needle = squash(quote)
  if (!needle) return []
  const starts: number[] = []
  let all = ''
  for (const p of list) {
    starts.push(all.length)
    all += p.text
  }
  /** 位置落在哪一段。空的段落（图片）长度为 0，取最后一个起点不超过它的 */
  const at = (offset: number) => {
    let [lo, hi] = [0, starts.length - 1]
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (starts[mid]! <= offset) lo = mid
      else hi = mid - 1
    }
    return lo
  }
  const out: [number, number][] = []
  for (let i = all.indexOf(needle); i >= 0; i = all.indexOf(needle, i + 1)) out.push([at(i), at(i + needle.length - 1)])
  return out
}

/** 网页上圈中的内容对应源码的哪几段。找不到时返回 null */
export function locate(passages: Passages, pick: Pick): [first: number, last: number] | null {
  const { list, blocks } = passages
  if (pick.block) {
    const same = blocks.filter((b) => b.line === pick.line)
    const hit = same[pick.nth] ?? same.at(-1)
    return hit ? [hit.first, hit.last] : byLine(list, pick)
  }
  const found = occurrences(passages, pick.quote)
  if (found.length && found.length === pick.total) return found[pick.nth] ?? found[0]!
  if (found.length) {
    const far = ([first]: [number, number]) => Math.abs(list[first]!.line - pick.line)
    return found.reduce((best, f) => (far(f) < far(best) ? f : best))
  }
  // 网页显示的文字和源码不同，例如公式、日期和表格里算出来的结果
  return byLine(list, pick)
}

function byLine(list: Passage[], { line, endLine }: Pick): [number, number] | null {
  if (!line) return null
  const first = list.findIndex((p) => p.endLine >= line)
  if (first < 0) return null
  let last = first
  while (last + 1 < list.length && list[last + 1]!.line <= Math.max(line, endLine)) last++
  return [first, last]
}
