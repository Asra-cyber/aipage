import { type DefaultTreeAdapterTypes as Tree, defaultTreeAdapter as adapter, parse } from 'parse5'

export type Node = Tree.ChildNode
export type Element = Tree.Element

export const isElement = (node: Node | undefined): node is Element => Boolean(node && 'tagName' in node)
export const isText = (node: Node): node is Tree.TextNode => node.nodeName === '#text'
export const attr = (el: Element, name: string): string | undefined => el.attrs?.find((a) => a.name === name)?.value
export const kids = (el: Element): Node[] => el.childNodes.filter((n) => n.nodeName !== '#comment')
export const childElements = (el: Element): Element[] => el.childNodes.filter(isElement)
export const isBlank = (node: Node) => isText(node) && !node.value.trim()

export const textContent = (node: Node): string =>
  isText(node) ? node.value : isElement(node) ? node.childNodes.map(textContent).join('') : ''

export function* descendants(root: Tree.ParentNode): Generator<Element> {
  for (const node of root.childNodes) {
    if (!isElement(node)) continue
    yield node
    yield* descendants(node)
  }
}

/** HTML 解析器不认自定义标签的自闭合写法，会把后面的内容都当成它的子节点 */
const SELF_CLOSING = /<(chart|file|iframe|video|audio|chat-card|chat_card|cite|whiteboard|latex|callout|grid|column|checkbox|span|p|time|bookmark|button|sheet|bitable|task|okr|poll|mindnote|sub-page-list|html5-block|synced_reference)(?![\w-])((?:"[^"]*"|'[^']*'|[^'"<>])*?)\/>/gi

export type Mode = 'feishu' | 'free'

export interface Source {
  html: string
  root: Element
  head: Element
  body: Element
  mode: Mode
  style: string
  /** 飞书文档模式的配色 */
  palette: string
  /** 所有标题自动编号 */
  numbered: boolean
  title: string
  titleLine: number
  cover: string
}

/** 模式和风格写在 <meta> 里，文件自己就能说明该怎么处理 */
export function readSource(input: string): Source {
  const html = input.replace(SELF_CLOSING, '<$1$2></$1>')
  const document = parse(html, { sourceCodeLocationInfo: true })
  const root = document.childNodes.find((n): n is Element => isElement(n) && n.tagName === 'html')!
  const [head, body] = ['head', 'body'].map((tag) => childElements(root).find((e) => e.tagName === tag)) as [Element, Element]
  const meta = (name: string) =>
    childElements(head).filter((e) => e.tagName === 'meta' && attr(e, 'name')?.toLowerCase() === name).map((e) => attr(e, 'content')?.trim() ?? '')[0] ?? ''
  const title = childElements(head).find((e) => e.tagName === 'title')
  return {
    html, root, head, body: body ?? adapter.createElement('body', root.namespaceURI, []),
    mode: meta('mode').toLowerCase() === 'free' ? 'free' : 'feishu',
    style: meta('style').toLowerCase(),
    palette: meta('palette').toLowerCase(),
    numbered: meta('numbering').toLowerCase() === 'auto',
    cover: meta('cover'),
    title: title ? textContent(title).replace(/\s+/g, ' ').trim() : '',
    titleLine: title ? lineOf(title) : 0,
  }
}

export const lineOf = (el: Element): number => el.sourceCodeLocation?.startLine ?? 0

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: '\u00a0' }

/** 元素内部的原文。公式、图表和代码里的 < 忘记转义时，仍能取到完整内容 */
export function innerSource(el: Element, html: string): { text: string; unescaped: boolean } {
  const at = el.sourceCodeLocation
  if (!childElements(el).length || !at?.startTag || !at.endTag) return { text: textContent(el), unescaped: false }
  const raw = html.slice(at.startTag.endOffset, at.endTag.startOffset)
  return { text: raw.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, e: string) => ENTITIES[e]!), unescaped: true }
}

/** 需要随文档一起保存的本地文件 */
export const isLocalRef = (ref: string) => Boolean(ref) && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\?)/i.test(ref)

export function safeDecode(value: string) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export const fileNameOf = (ref: string) => safeDecode(ref.split(/[?#]/)[0]!.split('/').pop() ?? '')

/** 修改 <head> 里的一项设置，其余源码保持不变。value 为空时去掉这一项 */
export function setMeta(html: string, name: string, value: string): string {
  const tag = value ? `<meta name="${name}" content="${value}">` : ''
  const existing = new RegExp(`<meta\\s+name=["']?${name}["']?\\s[^>]*>\\n?`, 'i')
  if (existing.test(html)) return html.replace(existing, () => tag && `${tag}\n`)
  if (!tag) return html
  return /<title/i.test(html) ? html.replace(/<title/i, (m) => `${tag}\n${m}`) : `${tag}\n${html}`
}

/** 修改标题，其余源码保持不变 */
export function setTitle(html: string, title: string): string {
  const tag = `<title>${title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</title>`
  const source = readSource(html)
  const at = childElements(source.head).find((e) => e.tagName === 'title')?.sourceCodeLocation
  if (at) return source.html.slice(0, at.startOffset) + tag + source.html.slice(at.endOffset)
  return /<head[^>]*>/i.test(source.html) ? source.html.replace(/<head[^>]*>/i, (m) => `${m}\n${tag}`) : `${tag}\n${source.html}`
}
