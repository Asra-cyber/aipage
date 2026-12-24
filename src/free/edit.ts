/**
 * 在网页上直接改自由排版的文字。版面、样式和脚本都不动，只按位置替换源码里的文字。
 *
 * 可以改的是「一段文字」：整个元素里只有文字，或者夹在其他内容中间的几个字。
 * 段落和列表项还可以按回车拆成几个，或者整个删掉。
 */
import { defaultTreeAdapter as adapter } from 'parse5'
import { ApiError } from '../errors.ts'
import { attr, childElements, type Element, isBlank, isElement, isText, type Node, readSource, setTitle, type Source } from '../format/source.ts'

const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr'])
/** 一般整个就是一段文字的元素 */
const TEXTUAL = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'td', 'th', 'dt', 'dd', 'blockquote', 'figcaption', 'caption', 'summary', 'pre'])
/** 按回车时拆成两个 */
const SPLIT = new Set(['p', 'li', 'dd'])
const SKIP = new Set(['script', 'style', 'template', 'noscript', 'svg', 'math', 'textarea', 'select', 'button', 'input', 'iframe', 'canvas', 'video', 'audio', 'object', 'embed'])

interface Region {
  /** 文字在源码里的位置 */
  from: number
  to: number
  nodes: Node[]
  /** 可以拆分的元素：整个元素的位置和开始标签 */
  split?: { from: number; to: number; open: string; close: string }
  /** 整个元素都是这段文字 */
  element?: Element
}

const isMermaid = (el: Element) => /\bmermaid\b/.test(attr(el, 'class') ?? '')
/** 背景图的地址在预览时会换掉，不能跟着文字写回去 */
const isInline = (node: Node): boolean =>
  !isElement(node) || (INLINE.has(node.tagName) && !/url\(/i.test(attr(node, 'style') ?? '') && node.childNodes.every(isInline))
const hasDirectText = (nodes: Node[]) => nodes.some((n) => isText(n) && !isBlank(n))

function regionsOf(source: Source): Region[] {
  const out: Region[] = []
  const visit = (el: Element) => {
    if (SKIP.has(el.tagName) || isMermaid(el)) return
    const at = el.sourceCodeLocation
    const nodes = el.childNodes
    if (el !== source.body && at?.startTag && nodes.every(isInline) && (TEXTUAL.has(el.tagName) || hasDirectText(nodes))) {
      const [from, to] = [at.startTag.endOffset, at.endTag?.startOffset ?? at.endOffset]
      const split = SPLIT.has(el.tagName) ? { from: at.startOffset, to: at.endOffset, open: source.html.slice(at.startOffset, from), close: source.html.slice(to, at.endOffset) } : undefined
      out.push({ from, to, nodes, element: el, ...(split ? { split } : {}) })
      return
    }
    let run: Node[] = []
    const flush = () => {
      if (hasDirectText(run)) {
        while (isBlank(run[0]!)) run.shift()
        while (isBlank(run.at(-1)!)) run.pop()
        const [first, last] = [run[0]!.sourceCodeLocation, run.at(-1)!.sourceCodeLocation]
        if (first && last) out.push({ from: first.startOffset, to: last.endOffset, nodes: run })
      } else run.filter(isElement).forEach(visit)
      run = []
    }
    for (const node of nodes) {
      if (node.nodeName !== '#comment' && isInline(node)) run.push(node)
      else {
        flush()
        if (isElement(node)) visit(node)
      }
    }
    flush()
  }
  visit(source.body)
  return out
}

/** 给可以改的文字加上编号，供 public/free-edit.js 使用。会直接修改 source */
export function markRegions(source: Source): Source {
  regionsOf(source).forEach((region, i) => {
    const mark = { name: 'data-edit', value: String(i) }
    if (region.element) {
      region.element.attrs.push(mark, ...(region.split ? [{ name: 'data-split', value: '' }] : []))
      return
    }
    // 自己的标签名，不会碰上作者写的样式
    const wrap = adapter.createElement('edit-text', source.body.namespaceURI, [mark])
    adapter.insertBefore(region.nodes[0]!.parentNode!, wrap, region.nodes[0]!)
    for (const node of region.nodes) {
      adapter.detachNode(node)
      adapter.appendChild(wrap, node)
    }
  })
  return source
}

/** 编号 → 新的内容。拆成几个就有几项，整个删掉时为空 */
export type FreeChanges = Record<string, string[]>

/** title 是单独改过的标题。没有单独改时，原来和正文大标题相同的标题跟着大标题变 */
export function applyChanges(input: string, changes: FreeChanges, title?: string): string {
  const source = readSource(input)
  const heading = headingOf(source)
  const regions = regionsOf(source)
  const edits = Object.entries(changes).map(([key, parts]) => {
    const region = regions[Number(key)]
    if (!region || !Array.isArray(parts) || !parts.every((p) => typeof p === 'string') || (!region.split && parts.length !== 1)) {
      throw new ApiError(400, 'INVALID_ARGUMENT', '修改的位置和原文对不上', '刷新页面后重试')
    }
    if (!region.split) return { from: region.from, to: region.to, text: parts[0]! }
    const { from, to, open, close } = region.split
    // 同一行里的缩进也照着写，新的段落另起一行
    const indent = source.html.slice(0, from).match(/\n[ \t]*$/)?.[0] ?? ''
    // 同一个 id 不能出现两次
    const next = open.replace(/\sid=(?:"[^"]*"|'[^']*'|[^\s>]+)/i, '')
    return { from, to, text: parts.map((p, i) => (i ? next : open) + p + close).join(indent) }
  })
  let html = source.html
  for (const { from, to, text } of edits.sort((a, b) => b.from - a.from)) html = html.slice(0, from) + text + html.slice(to)
  const next = title?.replace(/\s+/g, ' ').trim() || (heading === source.title && headingOf(readSource(html))) || source.title
  return next === source.title ? html : setTitle(html, next)
}

/** 正文里第一个大标题的文字 */
const headingOf = (source: Source): string => {
  const find = (el: Element): Element | undefined => childElements(el).map((c) => (c.tagName === 'h1' ? c : find(c))).find(Boolean)
  const read = (node: Node): string => (isText(node) ? node.value : isElement(node) ? (node.tagName === 'br' ? ' ' : node.childNodes.map(read).join('')) : '')
  const h1 = find(source.body)
  return h1 ? read(h1).replace(/\s+/g, ' ').trim() : ''
}
