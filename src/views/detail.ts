import type { Viewer } from '../auth.ts'
import type { Doc } from '../db.ts'
import { articleHeader, IMPORT_MAP, tocNav } from '../export.ts'
import type { Rendered } from '../format/render.ts'
import { html, type Raw, raw } from '../lib/html.ts'
import type { Inspection, People } from '../library.ts'
import { allows, type Role, type Share, SHARE_LABELS } from '../sharing.ts'
import { modeLabel, spineOf } from './home.ts'
import { docMenu, icon, layout, loginLink, mark, modeSwitch, paletteMenu, PRODUCT, styleMenu, type Theme, themeButton, viewSwitch } from './layout.ts'
import { shareDialog } from './panels.ts'
import { avatars, byline } from './people.ts'

export interface DetailOptions {
  viewer: Viewer
  doc: Doc
  /** 自己的文档，显示在左边。没有登录的访客没有 */
  docs: Doc[]
  role: Role
  /** 能不能评论。没有登录的访客不能，也看不到 */
  comments: boolean
  /** 实际生效的分享范围，以及管理员允许的最大范围 */
  share: Share
  shareLimit: Share
  local: boolean
  url: string
  people: People
  /** 自由排版的网页在独立的框架里显示，没有正文 */
  article?: Rendered & { inspection: Inspection }
  theme: Theme
  railClosed: boolean
  tocClosed: boolean
  timeZone: string
}

export function detailPage(opts: DetailOptions): string {
  const { doc, docs, article, role, people, viewer } = opts
  const at = docs.findIndex((d) => d.id === doc.id)
  const [owner, editor] = [role === 'owner', allows(role, 'editor')]
  const errors = editor ? (article?.inspection.problems.filter((p) => p.level === 'error') ?? []) : []
  return layout({
    title: doc.title,
    theme: opts.theme,
    palette: article ? doc.style : '',
    bodyClass: `reader${viewer.guest ? ' reader-guest' : opts.railClosed ? ' rail-closed' : ''}${article ? '' : ' reader-free'}`,
    head: html`${article?.features.includes('math') && raw('<link rel="stylesheet" href="/static/katex/katex.min.css">')}
${article?.features.includes('mermaid') && raw('<script src="/static/mermaid.min.js" defer></script>')}
${article && raw('<script src="/static/article.js" defer></script><link rel="stylesheet" href="/static/editor.css">')}
${opts.comments && raw(`${article ? '<script src="/static/marker.js" defer></script>' : ''}<script src="/static/review.js" defer></script>`)}
${editor && raw(`<script type="importmap">${IMPORT_MAP}</script>`)}
${raw('<script src="/static/doc-panels.js" defer></script>')}`,
    body: html`
${!viewer.guest && html`<aside class="rail" id="rail">
  <div class="rail-top">
    <a class="brand" href="/" title="全部文档">${mark}${PRODUCT}</a>
    <label class="search">${icon('search')}<input type="search" id="rail-filter" placeholder="切换文档" aria-label="按标题筛选文档"></label>
  </div>
  <nav aria-label="我的文档"><ul id="rail-list">
    ${docs.map((d) => html`<li><a href="/d/${d.id}/" ${d.id === doc.id && raw('aria-current="page"')}><i class="spine" style="background:${spineOf(d)}"></i>${d.title}</a></li>`)}
  </ul></nav>
</aside>
<button type="button" class="rail-scrim" data-rail-toggle aria-label="关闭文档列表" tabindex="-1"></button>`}
<div class="reader-main">
  <header class="reader-bar">
    ${viewer.guest ? html`<a class="brand" href="/">${mark}${PRODUCT}</a>` : html`<button type="button" class="icon-button" data-rail-toggle aria-controls="rail" aria-label="显示或隐藏文档列表" title="显示或隐藏文档列表">${icon('menu')}</button>`}
    <p class="reader-title" id="reader-title">${doc.title}</p>
    ${!article && html`<span id="bar-people">${avatars(people)}</span>`}
    <span class="save-state" id="save-state" role="status"></span>
    <div class="reader-actions" id="reader-actions" data-id="${doc.id}" data-mode="${doc.mode}" data-role="${role}">
      ${editor && viewSwitch}
      ${owner && modeSwitch(doc.mode)}
      ${opts.comments && html`<button type="button" class="bar-button" id="review-toggle" aria-controls="review" aria-expanded="false" title="评论">${icon('comment')}<span>评论</span><b class="count" id="review-count" hidden></b></button>`}
      ${editor && (article ? paletteMenu(doc.style) : styleMenu(doc.style))}
      ${themeButton}
      ${owner && html`<button type="button" class="bar-button" data-share-open data-shared="${opts.share}" title="分享：${opts.local ? '只有这台电脑能打开' : SHARE_LABELS[opts.share]}">${icon('share')}<span>分享</span></button>`}
      ${owner && article && html`<button type="button" class="button button-primary" id="publish-open">${doc.cloud_url ? '打开' : '转成'}飞书<i>文档</i></button>`}
      ${viewer.guest && html`<a class="bar-button" href="/login?next=${encodeURIComponent(`/d/${doc.id}/`)}">登录</a>`}
      ${docMenu({ id: doc.id, owner, local: opts.local, free: !article })}
    </div>
  </header>
  ${article
    ? html`<div class="reader-columns with-toc">
    <main class="reader-article">
      ${errors.length > 0 && html`<p class="alert">有 ${errors.length} 处内容不符合飞书文档格式，转换前需要修改。<a href="#edit">去修改</a></p>`}
      <article class="article">${raw(article.cover)}${articleHeader(doc.title, html`<p class="article-meta">${byline(doc, people, opts.timeZone)}</p>`, opts.comments ? article.inspection.cloud!.titleLine : undefined)}${raw(article.html)}</article>
      ${at >= 0 && html`<nav class="pager" aria-label="切换文档">${pagerLink(docs[at - 1], '上一篇', 'prev')}${pagerLink(docs[at + 1], '下一篇', 'next')}</nav>`}
    </main>
    ${tocNav(article.inspection.toc, opts.tocClosed)}
  </div>${opts.comments && reviewPanel(doc, owner)}`
    : html`<div class="free-stage"><iframe class="free-frame" src="/d/${doc.id}/raw${opts.comments && raw('?review')}" title="${doc.title}（${modeLabel(doc)}）" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals allow-downloads"></iframe>${opts.comments && reviewPanel(doc, owner)}</div>`}
</div>
<p class="toast" id="toast" role="status"></p>
${opts.comments && html`<button type="button" class="refresh" id="refresh" hidden>内容已更新，点这里刷新</button>
<form class="composer" id="composer" hidden>
  <textarea rows="3" placeholder="${owner ? '想怎么改，或者问一个问题' : '写下你的意见'}" aria-label="评论"></textarea>
  <div><small></small><button type="button" class="text-button" data-cancel>取消</button><button class="button button-primary">添加</button></div>
</form>`}
<dialog class="dialog" id="panel" aria-label="文档信息"><button type="button" class="dialog-close" data-close aria-label="关闭">×</button><div id="panel-body"></div></dialog>
${owner && html`${switchDialog(doc)}${shareDialog({ doc, share: opts.share, limit: opts.shareLimit, local: opts.local, url: opts.url })}`}
${editor && changedDialog}
${owner && article && publishDialog(opts)}`,
  })
}

/** 评论栏的内容由 review.js 填入 */
const reviewPanel = (doc: Doc, owner: boolean) => html`
<aside class="review" id="review" aria-label="评论" data-cloud="${owner && doc.cloud_url ? '1' : ''}">
  <header><h2>评论</h2><button type="button" class="text-button" id="review-page">对全文提意见</button><button type="button" class="icon-button" id="review-close" aria-label="收起评论" title="收起评论">×</button></header>
  <p class="review-notice" id="review-notice" hidden></p>
  <div class="review-list" id="review-list"></div>
  <footer id="review-foot"></footer>
</aside>`

const pagerLink = (doc: Doc | undefined, label: string, rel: 'prev' | 'next'): Raw | undefined =>
  doc && html`<a class="pager-${rel}" rel="${rel}" href="/d/${doc.id}/"><small>${label}</small>${doc.title}</a>`

/** 切换之后内容又改过时，由用户决定用哪一版 */
const switchDialog = (doc: Doc): Raw => html`
<dialog class="dialog" id="switch" aria-labelledby="switch-title">
  <button type="button" class="dialog-close" data-close aria-label="关闭">×</button>
  <h2 id="switch-title">切换成${doc.mode === 'feishu' ? '自由排版' : '飞书文档'}</h2>
  <p>上次切换之后，这篇内容又改过。</p>
  <div class="switch-choices">
    <button type="button" data-use="content"><b>按现在的内容重新排版</b><small>保留刚才的修改，之前的${doc.mode === 'feishu' ? '自由排版' : '飞书文档'}版本会被替换</small></button>
    <button type="button" data-use="layout"><b>用切换之前的那一版</b><small>不含刚才的修改。改过的这一版会留着，还能切回来</small></button>
  </div>
</dialog>`

/** 编辑时发现别处改过同一篇文档 */
const changedDialog = html`
<dialog class="dialog" id="changed" aria-labelledby="changed-title">
  <h2 id="changed-title">这篇文档在别处改过</h2>
  <p>也可能是另一个标签页，或者 AI 通过命令行更新了它。自动保存已经暂停。</p>
  <div class="switch-choices">
    <button type="button" data-resolve="load"><b>载入最新的内容</b><small>这里还没保存的修改会丢掉</small></button>
    <button type="button" data-resolve="force"><b>用这里的内容覆盖</b><small>别处的修改会被替换，作者可以在修改历史里找回</small></button>
  </div>
</dialog>`

/** 各个状态的内容都写在页面里，由脚本切换显示哪一段 */
function publishDialog({ doc, viewer }: DetailOptions): Raw {
  const outdated = doc.cloud_url && doc.cloud_source_at !== doc.updated_at
  const state = doc.cloud_state === 'publishing' ? 'working' : !viewer.user ? 'login' : doc.cloud_state === 'failed' ? 'failed' : doc.cloud_url ? 'done' : 'ready'
  return html`
<dialog class="dialog" id="publish" data-state="${state}" aria-labelledby="publish-title">
  <button type="button" class="dialog-close" data-close aria-label="关闭">×</button>
  <h2 id="publish-title">${doc.cloud_url ? '飞书文档' : '转成飞书文档'}</h2>
  <section data-for="login">
    <p>登录飞书后，会在你的云空间里创建一篇飞书文档。</p>
    <div class="dialog-actions">${loginLink(viewer, `/d/${doc.id}/#publish`, 'button button-primary')}</div>
  </section>
  <section data-for="ready">
    <p>内容通过飞书开放接口逐项写入，不经过大模型，文字不会被改动。新文档只有你自己能看到。</p>
    <p class="publish-comments" hidden></p>
    <label class="field-input">存放的文件夹（可选）<input type="url" id="publish-folder" placeholder="粘贴飞书文件夹链接，不填则放在“我的空间”" autocomplete="off"></label>
    <div class="dialog-actions"><button type="button" class="button button-primary" data-publish="">开始转换</button></div>
  </section>
  <section data-for="working">
    <p id="publish-stage" role="status">${doc.cloud_stage || '准备中'}</p>
    <progress id="publish-progress" max="100" value="${doc.cloud_progress}"></progress>
    <p class="muted">可以关闭这个页面，转换会继续。</p>
  </section>
  <section data-for="done">
    <p id="publish-summary">${outdated ? '转换之后又有修改，还没有同步到飞书文档。' : '飞书文档和这里的内容一致。'}</p>
    <div id="publish-plan" data-outdated="${outdated ? '1' : ''}"></div>
    <p class="publish-comments" hidden></p>
    <ul class="publish-notes" id="publish-notes">${doc.cloud_notes.map((n) => html`<li>${n}</li>`)}</ul>
    <div class="dialog-actions">
      <button type="button" class="button" data-publish="new">另建一篇</button>
      <button type="button" class="button" data-publish="" id="publish-update" ${!outdated && 'hidden'}>更新飞书文档</button>
      <a class="button button-primary" id="publish-link" href="${doc.cloud_url}" target="_blank" rel="noopener noreferrer">打开飞书文档</a>
    </div>
  </section>
  <section data-for="failed">
    <p class="alert" id="publish-error">${doc.cloud_error}</p>
    <p class="muted" id="publish-hint"></p>
    <div class="dialog-actions"><button type="button" class="button button-primary" data-publish="">重试</button></div>
  </section>
</dialog>`
}
