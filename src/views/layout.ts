import type { Viewer } from '../auth.ts'
import type { Doc } from '../db.ts'
import { DEFAULT_PALETTE, type Palette, PALETTES, paletteCss, paletteOf } from '../format/palettes.ts'
import { STYLES } from '../free/presets.ts'
import { html, type Raw, raw } from '../lib/html.ts'
import { type Share, SHARE_LABELS } from '../sharing.ts'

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
  fold: '<path d="m5 5 5 5-5 5M11 5l5 5-5 5"/>',
  publish: '<path d="M3.500 9.800 16.500 4l-4 12.500-3-5-6-1.700ZM9.500 11.500 16.500 4"/>',
  pull: '<path d="M16.500 9V4.500h-13V14h2v3L9 14h1M13.500 10.500V17m-2.500-2.500 2.500 2.500 2.500-2.500"/>',
  swap: '<path d="M4 7.500h12M13 4.500l3 3-3 3M16 13H4m3-3-3 3 3 3"/>',
  palette: '<path d="M10 3.500a6.500 6.500 0 1 0 0 13c1.200 0 1.600-.8 1.300-1.700-.4-1.200.2-2.100 1.500-2.100h1.500c1.400 0 2.200-.9 2.200-2.400 0-3.900-2.900-6.800-6.500-6.800Z"/><g fill="currentColor" stroke="none"><circle cx="7" cy="8.500" r="1"/><circle cx="10.500" cy="6.700" r="1"/><circle cx="6.800" cy="12" r="1"/></g>',
  info: '<circle cx="10" cy="10" r="6.500"/><path d="M10 9.200v4M10 6.700v.1"/>',
  history: '<path d="M4 10a6.200 6.200 0 1 0 1.900-4.500L4 7.300M4 4v3.300h3.300M10 6.800V10l2.300 1.600"/>',
  eye: '<path d="M2.800 10S5.400 5.200 10 5.200 17.200 10 17.200 10 14.600 14.800 10 14.800 2.800 10 2.800 10Z"/><circle cx="10" cy="10" r="2.100"/>',
  check: '<path d="m4.500 10.500 3.700 3.700 7.300-8"/>',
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

/** 菜单里的一行。note 是右边的灰字，写现在的状态 */
const item = (name: keyof typeof ICONS, label: string, attrs: string, note: Raw | string | false = ''): Raw =>
  html`<button type="button" ${raw(attrs)}>${icon(name)}<span>${label}</span>${note && html`<small>${note}</small>`}</button>`

/** 在菜单里展开的配色或风格 */
const paletteItems = (current: string): Raw => html`
<details class="menu-more"><summary>${icon('palette')}<span>配色</span><small>${paletteOf(current).label}</small></summary>
  <div>${PALETTES.map((p) => html`<button type="button" data-palette="${p.name}" title="${p.look}" aria-pressed="${String(p.name === (current || DEFAULT_PALETTE.name))}"><i class="chip-face" style="background:${stripes(p, '90deg')}"></i><span>${p.label}</span></button>`)}</div>
</details>`

const styleItems = (current: string): Raw => {
  const now = STYLES.find((s) => s.name === current)
  return html`
<details class="menu-more"><summary>${icon('palette')}<span>风格</span><small>${now?.label ?? '没有选'}</small></summary>
  <div>${STYLES.map((s) => html`<button type="button" data-style="${s.name}" title="${s.look}" aria-pressed="${String(s === now)}"><i class="chip-face" style="background:linear-gradient(90deg,${s.spine} 34%,${s.field} 34%)"></i><span>${s.label}</span></button>`)}</div>
</details>`
}

/** 在阅读和编辑之间切换，由 app.js 处理 */
export const viewSwitch = html`
<div class="editor-view" id="view-switch" role="radiogroup" aria-label="阅读或编辑">${[['read', '阅读'], ['edit', '编辑']].map(([value, label]) => html`<label><input type="radio" name="view" value="${value!}" autocomplete="off" ${value === 'read' && 'checked'}><span>${label!}</span></label>`)}</div>`

export interface MenuOptions {
  doc: Doc
  /** 能编辑，以及是不是作者 */
  editor: boolean
  owner: boolean
  comments: boolean
  share: Share
  local: boolean
}

/** 右上角的菜单，文档能做的事都在这里。分享和各个面板由 doc-panels.js 处理，评论由 review.js，其余由 app.js */
export function docMenu({ doc, editor, owner, comments, share, local }: MenuOptions): Raw {
  const free = doc.mode === 'free'
  const groups = [
    owner && [
      !free && item('publish', doc.cloud_url ? '打开飞书文档' : '转成飞书文档', 'id="publish-open"'),
      item('share', '分享', 'data-share-open', html`<i data-shared="${share}">${local ? '' : SHARE_LABELS[share]}</i>`),
    ],
    comments && [
      item('comment', '评论全文', 'data-comment="page"'),
      owner && doc.cloud_url && item('pull', '取回飞书里的评论', 'data-comment="pull"'),
      item('check', '已关闭的评论', 'data-comment="closed" hidden', html`<i id="closed-count"></i>`),
    ],
    [
      owner && item('swap', free ? '换成飞书文档' : '换成自由排版', `id="mode-switch" data-mode="${free ? 'feishu' : 'free'}"`),
      editor && (free ? styleItems(doc.style) : paletteItems(doc.style)),
      item('theme', '切换深浅色', 'data-theme-toggle'),
    ],
    [
      item('info', '文档详情', 'data-panel="details"'),
      owner && item('history', '修改历史', 'data-panel="history"'),
      owner && !local && item('eye', '访问记录', 'data-panel="visits"'),
    ],
    [
      ...[['html', 'HTML'], ['md', 'Markdown']].map(([format, label]) => html`<a href="/api/v1/documents/${doc.id}/export?format=${format!}" download>${icon('download')}<span>下载为 ${label!}</span></a>`),
      free && html`<a href="/d/${doc.id}/raw" target="_blank">${icon('external')}<span>在新窗口打开</span></a>`,
    ],
  ]
  return html`
<details class="palette-menu doc-menu"><summary class="icon-button" aria-label="更多" title="更多">${icon('more')}</summary>
  <div class="palette-list menu-list">${groups.filter((g) => g !== false).map((g) => html`<div>${g}</div>`)}</div>
</details>`
}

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
