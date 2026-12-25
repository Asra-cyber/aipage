import type { Viewer } from '../auth.ts'
import { DEFAULT_PALETTE, type Palette, PALETTES, paletteCss, paletteOf } from '../format/palettes.ts'
import { STYLES } from '../free/presets.ts'
import { html, type Raw, raw } from '../lib/html.ts'

export const PRODUCT = 'aipage'

export type Theme = 'light' | 'dark' | ''

const ICONS = {
  menu: '<path d="M3 5.500h14M3 10h14M3 14.500h8"/>',
  search: '<circle cx="9" cy="9" r="5.200"/><path d="m13 13 4 4"/>',
  theme: '<circle cx="10" cy="10" r="6.500"/><path d="M10 3.500v13a6.500 6.500 0 0 0 0-13Z" fill="currentColor" stroke="none"/>',
  edit: '<path d="m4 16 .8-3.400L13.600 3.800l2.600 2.600-8.800 8.800L4 16Z"/>',
  file: '<path d="M6 3h6l3 3v11H6zM12 3v3h3"/>',
  download: '<path d="M10 3v9m-3.500-3.500L10 12l3.500-3.500M4 16h12"/>',
  external: '<path d="M8 5H5v10h10v-3M11 4h5v5M16 4l-7 7"/>',
  more: '<g fill="currentColor" stroke="none"><circle cx="4.500" cy="10" r="1.500"/><circle cx="10" cy="10" r="1.500"/><circle cx="15.500" cy="10" r="1.500"/></g>',
  share: '<path d="M11 4.500 16.500 9 11 13.500V11c-4 0-6 1.200-7.500 4C3.800 10.500 6 7.300 11 7Z"/>',
  trash: '<path d="M4 6h12M8 6V4h4v2M6 6l.7 10h6.600L14 6"/>',
  comment: '<path d="M3.500 4.500h13v9.500H9L5.500 17v-3h-2z"/>',
} as const

export const icon = (name: keyof typeof ICONS) =>
  raw(
    `<svg class="icon" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`,
  )

/** 标志是书法的第一笔：点 */
export const mark = raw('<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><path d="M5 2h15l7 7v21H5Z"/><path d="m13 13-4.500 5 4.500 5m6-10 4.500 5-4.500 5" fill="none" stroke="#fff" stroke-width="2.800"/></svg>')

export function layout(opts: { title: string; theme: Theme; body: Raw; head?: Raw; bodyClass?: string; palette?: string }): string {
  return html`<!DOCTYPE html>
<html lang="zh-CN"${raw(opts.theme ? ` data-theme="${opts.theme}"` : '')}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${opts.title}</title>
<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/static/article.css">
<style>${raw(paletteCss(paletteOf(opts.palette ?? '')))}</style>
<link rel="stylesheet" href="/static/app.css">
<script src="/static/app.js" defer></script>
${opts.head}
</head>
<body class="${opts.bodyClass}">
${opts.body}
</body>
</html>`.value
}

export const themeButton = html`<button type="button" class="icon-button" data-theme-toggle aria-label="切换深浅色" title="切换深浅色">${icon('theme')}</button>`

/** 带复制按钮的命令或地址 */
export const copyable = (text: string) =>
  html`<div class="copyable"><code>${text}</code><button type="button" data-copy>复制</button></div>`

/** 色条：把一套配色的代表色依次排开 */
const stripes = (p: Palette, direction = '180deg', colors = p.swatches) => {
  const share = 100 / colors.length
  return `linear-gradient(${direction},${colors.map((c, i) => `${c} ${(i * share).toFixed(1)}% ${((i + 1) * share).toFixed(1)}%`).join(',')})`
}

const tile = (name: string, value: string, checked: boolean, look: string, label: string, face: Raw, data = '') => html`
<label class="tile"><input type="radio" name="${name}" value="${value}" data-look="${look}" ${raw(data)} ${checked && 'checked'}>${face}<span class="tile-name">${label}</span></label>`

/** 配色选择，每套是一张色卡。最深的颜色就是首页选中后的背景色，不放进色卡，否则会和背景混在一起。first 是第一项的文字，值为空 */
export const paletteTiles = (current: string, first: string, firstLook: string): Raw => html`
<fieldset class="tiles"><legend>配色</legend>
  ${tile('palette', '', !current, firstLook, first, html`<span class="tile-face tile-auto" aria-hidden="true">${mark}</span>`, `data-field="${DEFAULT_PALETTE.colors.button![0]}"`)}
  ${PALETTES.map((p) => tile('palette', p.name, p.name === current, `${p.scheme}。${p.look}`, p.label, html`<span class="tile-face" style="background:${stripes(p, '90deg', p.swatches.slice(1))}" aria-hidden="true"></span>`, `data-field="${p.colors.button![0]}"`))}
</fieldset>`

/** 风格选择，每种是一张小封面，用自己的字体写自己的名字 */
export const styleTiles = (current: string, first: string, firstLook: string): Raw => html`
<fieldset class="tiles"><legend>风格</legend>
  ${tile('style', '', !current, firstLook, first, html`<span class="tile-face tile-auto" aria-hidden="true">${mark}</span>`, 'data-field="#ff5a36" data-on="#2a0a12"')}
  ${STYLES.map((s) => tile('style', s.name, s.name === current, s.look, s.label, html`<span class="tile-face tile-${s.name}" style="background:${s.field};color:${s.on}" aria-hidden="true">${s.label[0]!}</span>`, `data-field="${s.field}" data-on="${s.on}"`))}
</fieldset>`

export const paletteMenu = (current: string): Raw => html`
<details class="palette-menu"><summary class="bar-button" title="换配色"><i class="chip-face" style="background:${stripes(paletteOf(current))}"></i><span>${paletteOf(current).label}</span></summary>
  <div class="palette-list">${PALETTES.map((p) => html`<button type="button" data-palette="${p.name}" aria-pressed="${String(p.name === (current || DEFAULT_PALETTE.name))}"><i class="chip-face" style="background:${stripes(p)}"></i><span><b>${p.label}</b><small>${p.look}</small></span></button>`)}</div>
</details>`

export const styleMenu = (current: string): Raw => {
  const now = STYLES.find((s) => s.name === current)
  const face = (s: (typeof STYLES)[number]) => html`<i class="chip-face" style="background:linear-gradient(90deg,${s.spine} 34%,${s.field} 34%)"></i>`
  return html`
<details class="palette-menu"><summary class="bar-button" title="换风格">${now ? face(now) : html`<i class="chip-face chip-none"></i>`}<span>${now?.label ?? '风格'}</span></summary>
  <div class="palette-list">${STYLES.map((s) => html`<button type="button" data-style="${s.name}" aria-pressed="${String(s === now)}">${face(s)}<span><b>${s.label}</b><small>${s.look}</small></span></button>`)}</div>
</details>`
}

/** 在两种写作方式之间切换。窄屏只显示前两个字 */
export const modeSwitch = (current: string): Raw => html`
<div class="editor-view mode-switch" id="mode-switch" role="radiogroup" aria-label="写作方式">${[['feishu', '飞书', '文档'], ['free', '自由', '排版']].map(([value, short, rest]) => html`<label><input type="radio" name="doc-mode" value="${value!}" aria-label="${short! + rest!}" autocomplete="off" ${value === current && 'checked'}><span>${short!}<i>${rest!}</i></span></label>`)}</div>`

/** 在阅读和编辑之间切换，由 app.js 处理 */
export const viewSwitch = html`
<div class="editor-view" id="view-switch" role="radiogroup" aria-label="阅读或编辑">${[['read', '阅读'], ['edit', '编辑']].map(([value, label]) => html`<label><input type="radio" name="view" value="${value!}" autocomplete="off" ${value === 'read' && 'checked'}><span>${label!}</span></label>`)}</div>`

/** 右上角的菜单。修改历史和访问记录只有作者能看，由 doc-panels.js 打开 */
export const docMenu = ({ id, owner, local, free }: { id: string; owner: boolean; local: boolean; free: boolean }): Raw => html`
<details class="palette-menu doc-menu"><summary class="icon-button" aria-label="更多" title="更多">${icon('more')}</summary>
  <div class="palette-list menu-list">
    <button type="button" data-panel="details">文档详情</button>
    ${owner && html`<button type="button" data-panel="history">修改历史</button>`}
    ${owner && !local && html`<button type="button" data-panel="visits">访问记录</button>`}
    <hr>
    ${[['html', '下载为 HTML', '一个文件，可以离线打开'], ['md', '下载为 Markdown', '有图片或附件时，一起打包成 zip']].map(([format, label, look]) => html`<a href="/api/v1/documents/${id}/export?format=${format!}" download>${label!}<small>${look!}</small></a>`)}
    ${free && html`<hr><a href="/d/${id}/raw" target="_blank">在新窗口打开</a>`}
  </div>
</details>`

/** 按固定宽度渲染真实页面，再缩小到容器里 */
export const sheet = (opts: { src?: string; title: string; width: number; free?: boolean; attrs?: string }): Raw => html`
<div class="sheet" data-width="${opts.width}"><iframe ${opts.src && raw(`src="${opts.src}"`)} title="${opts.title}" loading="lazy" tabindex="-1" style="width:${opts.width}px" ${raw(opts.attrs ?? '')} ${opts.free && raw('sandbox')}></iframe></div>`

export type Section = 'docs' | 'templates' | 'ai'

const NAV: [Section, string, string][] = [['docs', '/', '文档'], ['templates', '/templates', '模板'], ['ai', '/ai', '接入 AI']]

/** 需要在飞书里确认时，这一次点击就打开确认页，当前页面等待结果 */
export const loginLink = ({ confirm }: Viewer, next: string, className: string): Raw => {
  const login = `/auth/login?next=${encodeURIComponent(next)}`
  return confirm
    ? html`<a class="${className}" href="/auth/connect/open?step=${confirm}" target="_blank" rel="noopener" data-connect="${login}">登录飞书</a>`
    : html`<a class="${className}" href="${login}">登录飞书</a>`
}

export const siteHeader = (viewer: Viewer, current?: Section) => html`
<header class="site-header">
  <a class="brand" href="/">${mark}${PRODUCT}</a>
  <nav class="site-nav" aria-label="主导航">${NAV.map(([id, href, label]) => html`<a href="${href}" ${id === current && raw('aria-current="page"')}>${label}</a>`)}</nav>
  <div class="site-user">
    ${themeButton}
    ${viewer.user
      ? html`${viewer.user.avatar_url && html`<img src="${viewer.user.avatar_url}" alt="" width="26" height="26" referrerpolicy="no-referrer">`}
    <span>${viewer.user.name}</span>
    <form method="post" action="/auth/logout"><button class="text-button">退出</button></form>`
      : loginLink(viewer, '/', 'text-button')}
  </div>
</header>`
