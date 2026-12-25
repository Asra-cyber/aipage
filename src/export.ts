import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Doc } from './db.ts'
import { paintSvg, paletteCss, paletteOf } from './format/palettes.ts'
import { toMarkdown } from './format/markdown.ts'
import type { Feature, Rendered } from './format/render.ts'
import { fileNameOf } from './format/source.ts'
import { type TocItem, Type } from './format/types.ts'
import { MERMAID_START, needsMermaid } from './free/page.ts'
import { html, type Raw, raw } from './lib/html.ts'
import { zip, type ZipEntry } from './lib/zip.ts'
import type { Library } from './library.ts'

const distOf = (name: string) => dirname(fileURLToPath(import.meta.resolve(name)))
const KATEX = distOf('katex')
export const VENDOR = {
  katexCss: join(KATEX, 'katex.min.css'),
  katexFonts: join(KATEX, 'fonts'),
  mermaid: join(distOf('mermaid'), 'mermaid.min.js'),
}
const ROOT = join(import.meta.dirname, '..')
/** 编辑器用到的模块，浏览器直接加载，不需要打包。importmap 告诉浏览器去哪里找 */
const MODULES = [
  ...['model', 'state', 'view', 'transform', 'keymap', 'history', 'commands', 'schema-list', 'inputrules', 'tables', 'dropcursor', 'gapcursor'].map((name) => `prosemirror-${name}`),
  'orderedmap', 'rope-sequence', 'w3c-keyname', 'katex',
]
export const LIBRARIES = new Map(MODULES.map((name) => [name, fileURLToPath(import.meta.resolve(name))]))
export const IMPORT_MAP = JSON.stringify({ imports: Object.fromEntries(MODULES.map((name) => [name, `/static/lib/${name}.js`])) })
export const PUBLIC_DIR = join(ROOT, 'public')
/** 供用户安装的命令行工具，由 npm run build 生成 */
export const CLI_PACKAGE = join(ROOT, 'dist/aipage-cli.tgz')

export const articleHeader = (title: string, meta?: Raw, line?: number): Raw => html`<header class="article-header"><h1${line && raw(` data-source-line="${line}"`)}>${title}</h1>${meta}</header>`

/** 目录只取最靠前的三级标题，缩进按实际出现的最高级别计算。mini 时收成一列细线，鼠标移上去才展开 */
export function tocNav(toc: TocItem[], mini = false): Raw | null {
  if (toc.length < 2) return null
  const top = Math.min(...toc.map((t) => t.level))
  const items = toc.filter((t) => t.level < top + 3)
  const list = (from: number, to: number): Raw => {
    const rows: Raw[] = []
    for (let i = from; i < to; ) {
      const t = items[i]!
      let end = i + 1
      while (end < to && items[end]!.level > t.level) end++
      const inner = end > i + 1
      rows.push(html`<li class="toc-${t.level - top + 1}">${inner && html`<button type="button" class="toc-fold" aria-expanded="true" aria-label="展开或收起：${t.text}"></button>`}<a href="#${t.id}" title="${t.text}">${t.text}</a>${inner && list(i + 1, end)}</li>`)
      i = end
    }
    return html`<ul>${rows}</ul>`
  }
  return html`<nav class="toc${mini && ' is-mini'}" aria-label="目录"><div class="toc-panel"><p>目录<button type="button" class="toc-toggle" aria-label="${mini ? '固定目录' : '收起目录'}" title="${mini ? '固定目录' : '收起目录'}">${raw('<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-5 5 5 5M9 5l-5 5 5 5"/></svg>')}</button></p><div class="toc-list">${list(0, items.length)}</div></div></nav>`
}

export function standalonePage(title: string, article: Pick<Rendered, 'cover' | 'html'>, toc: TocItem[], head: Raw, theme = ''): string {
  return html`<!DOCTYPE html>
<html lang="zh-CN"${raw(theme ? ` data-theme="${theme}"` : '')}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
${head}
</head>
<body class="standalone with-toc">
<main><article class="article">${raw(article.cover)}${articleHeader(title)}${raw(article.html)}</article></main>
${tocNav(toc)}
</body>
</html>`.value
}

/** 在线预览：样式和脚本引用服务上的文件 */
/** 缩略图不加载脚本，图表的位置留空，也不显示目录 */
export const linkedHead = (features: Feature[], palette: string, thumb = false): Raw => html`<link rel="stylesheet" href="/static/article.css"><style>${raw(paletteCss(paletteOf(palette)))}</style>
${features.includes('math') && raw('<link rel="stylesheet" href="/static/katex/katex.min.css">')}
${thumb && raw('<style>pre.mermaid{height:260px;color:transparent!important}.with-toc{--left:40px}.toc{display:none}</style>')}
${!thumb && features.includes('mermaid') && raw('<script src="/static/mermaid.min.js" defer></script>')}
${!thumb && raw('<script src="/static/article.js" defer></script>')}`

const script = (code: string) => raw(`<script>${code.replace(/<\/(script)/gi, '<\\/$1')}</script>`)

let katexCss: Promise<string> | undefined
/** 公式字体直接写进样式，只保留 woff2 */
const inlineKatex = () =>
  (katexCss ??= (async () => {
    const css = (await readFile(VENDOR.katexCss, 'utf8')).replace(/,url\([^)]*\.(?:woff|ttf)\) format\("[^"]*"\)/g, '')
    const fonts = new Map<string, string>()
    for (const f of await readdir(VENDOR.katexFonts)) {
      if (f.endsWith('.woff2')) fonts.set(f, (await readFile(join(VENDOR.katexFonts, f))).toString('base64'))
    }
    return css.replace(/url\(fonts\/([\w-]+\.woff2)\)/g, (_, f: string) => `url(data:font/woff2;base64,${fonts.get(f)})`)
  })())

/** 单个 HTML 文件，不依赖本服务，双击就能打开 */
/** lines 为真时带上源码行号，供命令行检查排版时指出是哪一行 */
export async function exportHtml(library: Library, doc: Doc, lines = false): Promise<string> {
  if (doc.mode === 'free') return library.freePage(doc, { lines, ...(needsMermaid(doc.html) ? { mermaid: script(await readFile(VENDOR.mermaid, 'utf8')).value + script(MERMAID_START).value } : {}) })
  const article = await library.article(doc, { inline: true, lines })
  const { features, inspection } = article
  const [css, js, math, mermaid] = await Promise.all([
    readFile(join(PUBLIC_DIR, 'article.css'), 'utf8'),
    readFile(join(PUBLIC_DIR, 'article.js'), 'utf8'),
    features.includes('math') ? inlineKatex() : '',
    features.includes('mermaid') ? readFile(VENDOR.mermaid, 'utf8') : '',
  ])
  const page = standalonePage(doc.title, article, inspection.toc, raw(`<style>${css}${paletteCss(paletteOf(doc.style))}${math}</style>`))
  // 脚本放在正文之后，内嵌脚本不支持 defer
  return page.replace('</body>', () => `${mermaid ? script(mermaid).value : ''}${script(js).value}\n</body>`)
}

/** 只有文字时是一个 .md 文件；有图片或附件时，和它们一起打包成 zip */
export async function exportMarkdown(library: Library, doc: Doc, timeZone: string): Promise<{ name: string; type: string; body: Buffer }> {
  const cloud = library.cloudOf(doc)
  const refs = new Set([cloud.cover, ...[...cloud.blocks.values()].map((b) => b.local.src ?? '')])
  const found = new Map((await Promise.all([...refs].map(async (ref) => [ref, await library.readAsset(doc, ref)] as const))).filter((f): f is [string, Buffer] => Boolean(f[1])))
  const attachments = new Set([...cloud.blocks.values()].filter((b) => b.block_type === Type.File).map((b) => b.local.src))
  const entries = new Map<string, ZipEntry>()
  /** 不同目录下的文件可能重名，后面的加上序号 */
  const add = (key: string, folder: string, name: string, data: Uint8Array): string => {
    const known = entries.get(key)
    if (known) return known.name
    const [, stem = name, ext = ''] = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').match(/^(.*?)(\.\w+)?$/) ?? []
    const taken = new Set([...entries.values()].map((e) => e.name.toLowerCase()))
    let path = `${folder}/${stem}${ext}`
    for (let i = 2; taken.has(path.toLowerCase()); i++) path = `${folder}/${stem}-${i}${ext}`
    entries.set(key, { name: path, data })
    return path
  }
  const text = toMarkdown(cloud, {
    timeZone,
    file: (source) => {
      if ('svg' in source) return add(source.svg, 'images', '图.svg', Buffer.from(paintSvg(source.svg, paletteOf(cloud.palette))))
      const data = found.get(source.ref)
      return data ? add(source.ref, attachments.has(source.ref) ? 'files' : 'images', fileNameOf(source.ref) || '文件', data) : ''
    },
  })
  const name = fileTitle(doc)
  if (!entries.size) return { name: `${name}.md`, type: 'text/markdown; charset=utf-8', body: Buffer.from(text) }
  return { name: `${name}.zip`, type: 'application/zip', body: zip([{ name: `${name}.md`, data: Buffer.from(text) }, ...entries.values()]) }
}

/** 可以用作文件名的标题 */
export const fileTitle = (doc: Doc) => doc.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80)
