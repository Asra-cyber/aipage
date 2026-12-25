import type { Viewer } from '../auth.ts'
import type { Doc, Settings } from '../db.ts'
import { DEFAULT_PALETTE, paletteOf } from '../format/palettes.ts'
import { formatDate } from '../format/text.ts'
import { STYLES } from '../free/presets.ts'
import { html, type Raw, raw } from '../lib/html.ts'
import { SHARE_LABELS } from '../sharing.ts'
import { icon, layout, paletteTiles, PRODUCT, sheet, siteHeader, styleTiles, type Theme } from './layout.ts'

/** 当天只显示时间，当年省略年份 */
export function formatWhen(ms: number, timeZone: string, now = Date.now()): string {
  if (!ms) return ''
  const day = (t: number) => formatDate(t, 'yyyy-MM-dd', timeZone)
  if (day(ms) === day(now)) return `今天 ${formatDate(ms, 'HH:mm', timeZone)}`
  const sameYear = day(ms).slice(0, 4) === day(now).slice(0, 4)
  return formatDate(ms, sameYear ? 'MM-dd HH:mm' : 'yyyy-MM-dd', timeZone)
}

const styleOf = (doc: Doc) => STYLES.find((s) => s.name === doc.style)

/** 代表一篇文档的小色条 */
export const spineOf = (doc: Doc) => (doc.mode === 'feishu' ? paletteOf(doc.style).colors['ramp-4']![0] : (styleOf(doc)?.spine ?? '#8a8a88'))

export const modeLabel = (doc: Doc) => (doc.mode === 'feishu' ? '飞书文档' : (styleOf(doc)?.label ?? '自由排版'))

function cloudState(doc: Doc): Raw | string {
  if (doc.mode === 'free') return ''
  if (doc.cloud_state === 'publishing') return html`<span>正在转换 ${doc.cloud_progress}%</span>`
  if (doc.cloud_state === 'failed') return html`<span class="is-bad" title="${doc.cloud_error}">转换失败</span>`
  if (!doc.cloud_url) return ''
  const label = doc.cloud_source_at === doc.updated_at ? '在飞书打开' : '飞书里不是最新'
  return html`<a href="${doc.cloud_url}" target="_blank" rel="noopener noreferrer">${label}</a>`
}

const item = (doc: Doc, timeZone: string) => html`
<li class="doc" data-id="${doc.id}" data-title="${doc.title}" data-excerpt="${doc.excerpt}" data-mode="${doc.mode}" data-updated="${doc.updated_at}" data-created="${doc.created_at}">
  ${sheet({ src: `/d/${doc.id}/raw?thumb=1`, title: '', width: doc.mode === 'free' ? 1200 : 900, free: doc.mode === 'free' })}
  <h3><a href="/d/${doc.id}/">${doc.title}</a></h3>
  <p><i class="spine" style="background:${spineOf(doc)}"></i>${modeLabel(doc)}<time>${formatWhen(doc.updated_at, timeZone)}</time>${doc.share !== 'private' && html`<span class="doc-shared">${SHARE_LABELS[doc.share]}</span>`}${cloudState(doc)}</p>
  <div class="doc-actions">
    <a class="icon-button" href="/d/${doc.id}/#edit" title="编辑" aria-label="编辑《${doc.title}》">${icon('edit')}</a>
    <button type="button" class="icon-button" data-action="delete" title="删除" aria-label="删除《${doc.title}》">${icon('trash')}</button>
  </div>
</li>`

/** 首页展示每种风格时用的模板，与 app.js 里的 demos 一致 */
const STAGE: Record<string, string> = { gazette: 'article', grid: 'proposal', manual: 'guide', ledger: 'report', poster: 'launch', night: 'story' }

const actions = html`
<div class="field-actions">
  <button type="button" class="button button-field" data-new>新建</button>
  <a class="field-link" href="/templates">从模板开始</a>
  <button type="button" class="field-link" data-copy-guide>复制写作说明给 AI</button>
</div>`

/** 收窄的一侧显示的切换按钮。整块色面都能点，按钮负责告诉人可以点 */
const switchTo = (mode: string, label: string) => html`<label class="field-switch" for="mode-${mode}">改用${label}<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 10h13M11 5l5 5-5 5"/></svg></label>`

export function homePage(opts: { viewer: Viewer; docs: Doc[]; settings: Settings; theme: Theme; timeZone: string }): string {
  const { docs, settings } = opts
  const style = STYLES.find((s) => s.name === settings.style)
  const field = settings.palette ? paletteOf(settings.palette) : DEFAULT_PALETTE
  return layout({
    title: PRODUCT,
    theme: opts.theme,
    bodyClass: 'site',
    body: html`
${siteHeader(opts.viewer, 'docs')}
<form class="stage" id="mode" data-mode="${settings.mode}" aria-label="AI 的写作方式">
  <section class="field" data-field="feishu" style="--field:${field.colors.button![0]};--on:#fff">
    <div class="field-text">
      <label class="field-pick"><input type="radio" name="mode" id="mode-feishu" value="feishu" ${settings.mode === 'feishu' && 'checked'}><b>飞书文档</b></label>
      <p>格式和飞书里的一样，<br>写好一键转过去。</p>
      ${switchTo('feishu', '飞书文档')}
      <div class="field-more">${paletteTiles(settings.palette, 'AI 选', '由 AI 按内容挑选配色')}<p class="look" aria-live="polite"></p>${actions}</div>
    </div>
    ${sheet({ src: `/templates/feishu/weekly?palette=${settings.palette}`, title: '飞书文档预览', width: 900 })}
  </section>
  <section class="field" data-field="free" style="--field:${style?.field ?? '#ff5a36'};--on:${style?.on ?? '#2a0a12'}">
    <div class="field-text">
      <label class="field-pick"><input type="radio" name="mode" id="mode-free" value="free" ${settings.mode === 'free' && 'checked'}><b>自由排版</b></label>
      <p>放开格式，由 AI 设计版面。<br>只存成网页，不进飞书。</p>
      ${switchTo('free', '自由排版')}
      <div class="field-more">${styleTiles(settings.style, 'AI 选', '由 AI 按内容挑选风格，或自己设计')}<p class="look" aria-live="polite"></p>${actions}</div>
    </div>
    ${sheet({ src: `/templates/free/${style ? STAGE[style.name] : 'launch'}?style=${style?.name ?? 'poster'}`, title: '自由排版预览', width: 1200, free: true })}
  </section>
</form>
<p class="toast" id="toast" role="status"></p>

<main class="shelf" id="docs" ${!docs.length && raw('data-empty')}>
  <header class="shelf-bar">
    <h1>我的文档<span id="count">${docs.length}</span></h1>
    <div class="tabs" role="radiogroup" aria-label="按格式筛选">
      ${[['', '全部'], ['feishu', '飞书文档'], ['free', '自由排版']].map(([value, label]) => html`<label><input type="radio" name="kind" value="${value}" ${!value && 'checked'}><span>${label}</span></label>`)}
    </div>
    <label class="search">${icon('search')}<input type="search" id="filter" placeholder="搜索" aria-label="搜索标题和摘要"></label>
    <select id="sort" aria-label="排序方式"><option value="updated">最近修改</option><option value="created">最近创建</option><option value="title">按标题</option></select>
  </header>
  <ul class="docs" id="doc-list">${docs.map((d) => item(d, opts.timeZone))}</ul>
  <p class="empty" id="no-match" hidden>没有匹配的文档</p>
  <p class="empty empty-first">这里还是空的。<a href="/templates">挑一个模板</a>，或者<a href="/ai">让 AI 写第一篇</a>。</p>
  <p class="page-error" id="page-error" role="alert"></p>
</main>
<dialog class="dialog" id="confirm-delete" aria-labelledby="confirm-title">
  <form method="dialog">
    <h2 id="confirm-title">删除这篇文档？</h2>
    <p>删除后无法恢复。已经转成的飞书文档不受影响。</p>
    <div class="dialog-actions"><button class="button" value="">取消</button><button class="button button-danger" value="delete">删除</button></div>
  </form>
</dialog>`,
  })
}
