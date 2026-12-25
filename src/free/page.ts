import { serializeOuter } from 'parse5'
import { UNTITLED } from '../format/parse.ts'
import { attr, childElements, descendants, type Element, isLocalRef, isText, lineOf, type Source } from '../format/source.ts'
import type { Problem } from '../format/types.ts'
import { styleCss, STYLES } from './presets.ts'

/** 会加载文件的属性 */
const FILE_ATTRS: Record<string, string[]> = {
  img: ['src'], source: ['src'], video: ['src', 'poster'], audio: ['src'], track: ['src'], script: ['src'], object: ['data'], embed: ['src'], link: ['href'], input: ['src'], image: ['href'],
}
/** 带 download 的链接指向附件 */
const fileAttrs = (el: Element) => (el.tagName === 'a' ? (attr(el, 'download') === undefined ? [] : ['href']) : (FILE_ATTRS[el.tagName] ?? []))
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")\s]+))\s*\)/g
const cssUrls = (css: string) => [...css.matchAll(CSS_URL)].map((m) => (m[1] ?? m[2] ?? m[3])!.trim())

const cssText = (el: Element) => el.childNodes.filter(isText).map((n) => n.value).join('')

export interface FreePage {
  title: string
  files: string[]
  problems: Problem[]
}

/** 自由排版的网页只检查会影响打开效果的问题，不限制写法 */
export function inspectFree(source: Source): FreePage {
  const problems: Problem[] = []
  const files = new Set<string>()
  const remote = new Map<string, number[]>()
  let styled = Boolean(source.style)
  for (const el of descendants(source.root)) {
    const refs = fileAttrs(el).map((name) => attr(el, name)?.trim() ?? '').filter(Boolean)
    if (el.tagName === 'style') refs.push(...cssUrls(cssText(el)))
    if (attr(el, 'style')) refs.push(...cssUrls(attr(el, 'style')!))
    if (el.tagName === 'style' || el.tagName === 'link' || attr(el, 'style')) styled = true
    for (const ref of refs) {
      if (isLocalRef(ref)) files.add(ref)
      else if ((el.tagName === 'script' || el.tagName === 'link') && URL.canParse(ref, 'https://x')) {
        const host = new URL(ref, 'https://x').host
        remote.set(host, [...(remote.get(host) ?? []), lineOf(el)])
      }
    }
  }
  if (!source.title) problems.push({ level: 'error', message: '缺少标题', hint: '在 <head> 里写 <title>网页标题</title>', lines: [1] })
  if (source.style && !STYLES.some((s) => s.name === source.style)) {
    problems.push({ level: 'error', message: `没有风格「${source.style}」`, hint: `可用：${STYLES.map((s) => s.name).join('、')}`, lines: [1] })
  }
  if (!styled) problems.push({ level: 'warning', message: '没有选风格，也没有写样式，页面会是浏览器的默认外观', hint: '加上 <meta name="style" content="风格名">，或自己写 <style>', lines: [1] })
  for (const [host, lines] of remote) problems.push({ level: 'warning', message: `依赖外部资源 ${host}，断网时会缺失`, hint: '把脚本和样式直接写在网页里', lines })
  return { title: source.title || UNTITLED, files: [...files], problems }
}

/** 用 <pre class="mermaid"> 写了流程图，并且没有自己引入脚本 */
export const needsMermaid = (html: string) => /<pre[^>]*\bclass=["'][^"']*\bmermaid\b/i.test(html) && !/<script[^>]*mermaid/i.test(html)

/** 画流程图，颜色取自网页当前的风格 */
export const MERMAID_START = `addEventListener('DOMContentLoaded',()=>{const i=document.body.appendChild(document.createElement('i')),c=document.createElement('canvas').getContext('2d',{willReadFrequently:true}),v=(n)=>{i.style.color='var(--'+n+')';c.clearRect(0,0,1,1);c.fillStyle=getComputedStyle(i).color;c.fillRect(0,0,1,1);return'#'+[...c.getImageData(0,0,1,1).data].slice(0,3).map((x)=>x.toString(16).padStart(2,'0')).join('')},[bg,ink,soft,line,accent,panel]=['bg','ink','soft','line','accent','panel'].map(v);i.remove();mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'base',themeVariables:{useGradient:false,dropShadow:'none',actorLineColor:line,signalColor:soft,background:bg,mainBkg:panel,primaryColor:panel,primaryBorderColor:accent,primaryTextColor:ink,secondaryColor:panel,tertiaryColor:panel,lineColor:soft,textColor:ink,edgeLabelBackground:bg,clusterBkg:bg,clusterBorder:line,noteBkgColor:panel,noteTextColor:ink,noteBorderColor:line,fontFamily:getComputedStyle(document.body).fontFamily,fontSize:'15px'}});mermaid.run({querySelector:'pre.mermaid'}).catch(()=>{})})`

/** 正文文字，用于摘要和搜索 */
export function freeText(source: Source): string {
  const skip = new Set(['script', 'style', 'template', 'svg'])
  const read = (el: Element): string => el.childNodes.map((n) => (isText(n) ? n.value : 'tagName' in n && !skip.has(n.tagName) ? ` ${read(n)} ` : '')).join('')
  return read(source.body).replace(/\s+/g, ' ').trim()
}

/** 拼成一个完整的网页：放入预设风格，把本地文件换成 resolve 给出的地址。会直接修改 source */
export function assembleFree(source: Source, resolve: (ref: string) => string | undefined, extraHead = '', lines = false): string {
  const swap = (ref: string) => (isLocalRef(ref) ? resolve(ref) : undefined) ?? ref
  const swapCss = (css: string) => css.replace(CSS_URL, (whole, a?: string, b?: string, c?: string) => {
    const ref = (a ?? b ?? c)!.trim()
    const next = swap(ref)
    return next === ref ? whole : `url("${next}")`
  })
  for (const el of descendants(source.root)) {
    if (lines && lineOf(el)) el.attrs.push({ name: 'data-source-line', value: String(lineOf(el)) })
    for (const a of el.attrs) {
      if (a.name === 'style') a.value = swapCss(a.value)
      else if (fileAttrs(el).includes(a.name)) a.value = swap(a.value.trim())
    }
    if (el.tagName === 'style') for (const n of el.childNodes) if (isText(n)) n.value = swapCss(n.value)
  }
  const head = childElements(source.head)
  const has = (name: string, value?: string) => head.some((e) => e.tagName === 'meta' && (value ? attr(e, name)?.toLowerCase() === value : attr(e, name) !== undefined))
  const css = STYLES.some((s) => s.name === source.style) ? `<style>${styleCss(source.style)}</style>` : ''
  const inject = [has('charset') ? '' : '<meta charset="utf-8">', has('name', 'viewport') ? '' : '<meta name="viewport" content="width=device-width, initial-scale=1">', css, extraHead].join('')
  // 预设风格放在最前面，作者自己写的样式可以覆盖它
  return `<!DOCTYPE html>\n${serializeOuter(source.root).replace(/<head[^>]*>/, (tag) => tag + inject)}`
}

