import { attr, type Element, isElement, isText, lineOf, type Node, type Source } from './source.ts'

/** 标来源时写“待确认”，表示这个数字还没有核实 */
export const isPending = (source: string) => /^(待确认|待核实|未确认|tbd|todo)$/i.test(source.trim())

/** 来源可以是文字、网址，或“名称 网址” */
export function readSourceNote(text: string): { label: string; url?: string } {
  const plain = text.replace(/\s+/g, ' ').trim()
  const url = plain.match(/https?:\/\/[^\s，。；）)]+/)?.[0]
  if (!url || !URL.canParse(url)) return { label: plain }
  const label = plain.replace(url, '').replace(/^[\s：:，,|]+|[\s：:，,|]+$/g, '')
  const { hostname, pathname } = new URL(url)
  return { label: label || `${hostname}${pathname === '/' ? '' : pathname}`, url }
}

const SKIP = new Set(['script', 'style', 'pre', 'code', 'latex', 'whiteboard', 'svg', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'h8', 'h9', 'time', 'cite', 'template', 'summary'])
/** 需要依据的数字：百分比、金额、倍数、以万和亿计的数，以及上千的数。年份、编号和“三个步骤”这类不算 */
const FIGURE = /(?:[¥￥$€£]\s*\d[\d,]*(?:\.\d+)?(?:\s*[万亿])?)|(?<![\w.第])\d[\d,]*(?:\.\d+)?\s*(?:[%％]|个百分点|[万亿]?(?:元|美元|港元|欧元)|[万亿]|倍)|(?<![\w.,\-/第])(?:\d{1,3}(?:,\d{3})+|\d{4,})(?:\.\d+)?(?![\w\-/年.])/g
const isYear = (text: string) => /^(19|20)\d\d$/.test(text)

export interface Unsourced {
  text: string
  line: number
}

/** 没有标来源的数字。一张表或一张图只算一处 */
export function unsourced(source: Source): Unsourced[] {
  const out: Unsourced[] = []
  const visit = (node: Node, line: number) => {
    if (isText(node)) {
      const start = node.sourceCodeLocation?.startLine ?? line
      for (const m of node.value.matchAll(FIGURE)) {
        const text = m[0].trim()
        if (!isYear(text)) out.push({ text, line: start + node.value.slice(0, m.index).split('\n').length - 1 })
      }
      return
    }
    if (!isElement(node) || SKIP.has(node.tagName) || attr(node, 'source') !== undefined) return
    const at = lineOf(node) || line
    if (node.tagName === 'chart') return void out.push({ text: attr(node, 'title') ? `图「${attr(node, 'title')}」` : '图', line: at })
    if (node.tagName === 'table') {
      const cells = (el: Element): boolean => el.childNodes.some((n) => (isText(n) ? /\d/.test(n.value) : isElement(n) && attr(n, 'source') === undefined && cells(n)))
      if (attr(node, 'data') !== undefined || cells(node)) out.push({ text: '表格', line: at })
      return
    }
    for (const n of node.childNodes) visit(n, at)
  }
  visit(source.body, 1)
  return out
}
