import type { Viewer } from '../auth.ts'
import type { Settings } from '../db.ts'
import { paletteOf } from '../format/palettes.ts'
import { STYLES, type Template, TEMPLATES } from '../free/presets.ts'
import { html } from '../lib/html.ts'
import { copyable, layout, paletteTiles, sheet, siteHeader, styleTiles, type Theme } from './layout.ts'

const card = (t: Template) => html`
<li class="template">
  ${sheet({ title: `${t.label}预览`, width: t.mode === 'free' ? 1200 : 900, free: t.mode === 'free', attrs: `data-template="${t.name}" data-mode="${t.mode}" data-default="${t.style}"` })}
  <h3>${t.label}</h3><p>${t.description}</p>
  <div class="template-actions">
    <button type="button" class="button button-primary" data-use="${t.name}" data-mode="${t.mode}">使用</button>
    <a class="button" href="/templates/${t.mode}/${t.name}" target="_blank" data-view="${t.name}">预览</a>
  </div>
</li>`

export function templatesPage(opts: { viewer: Viewer; theme: Theme; palette: string }): string {
  const list = (mode: string) => html`<ul class="templates templates-${mode}">${TEMPLATES.filter((t) => t.mode === mode).map(card)}</ul>`
  return layout({
    title: '模板',
    theme: opts.theme,
    bodyClass: 'site',
    body: html`
${siteHeader(opts.viewer, 'templates')}
<main id="templates">
  <section class="gallery">
    <header><h1>飞书文档</h1><div>${paletteTiles(opts.palette, '默认', '靛青。同一种蓝，从晨雾到深夜。')}<p class="look" aria-live="polite"></p></div></header>
    ${list('feishu')}
  </section>
  <section class="gallery gallery-dark" id="free">
    <header><h2>自由排版</h2><div>${styleTiles('', '推荐', '每个模板用最合适的风格')}<p class="look" aria-live="polite"></p></div></header>
    ${list('free')}
  </section>
  <p class="page-error" id="page-error" role="alert"></p>
</main>`,
  })
}

export function aiPage(opts: { viewer: Viewer; settings: Settings; theme: Theme; local: boolean; installCommand: string; loginCommand: string }): string {
  const style = STYLES.find((s) => s.name === opts.settings.style)
  const palette = opts.settings.palette && paletteOf(opts.settings.palette).label
  const mode = opts.settings.mode === 'feishu' ? `飞书文档${palette ? `，${palette}配色` : ''}` : `自由排版${style ? `，${style.label}风格` : ''}`
  return layout({
    title: '接入 AI',
    theme: opts.theme,
    bodyClass: 'site',
    body: html`
${siteHeader(opts.viewer, 'ai')}
<main class="ai">
  <section class="ai-lead">
    <div>
      <h1>你说要写什么，<br>AI 来写。</h1>
      <p>AI 按你在<a href="/">首页</a>选的方式写，现在是<b>${mode}</b>。</p>
    </div>
    <div class="terminal" role="img" aria-label="AI 使用命令行的过程：读取写作说明，检查，保存，转成飞书文档">
<p><i>你</i>用 aipage 写一份十二月的搜索周报</p>
<p><i>AI</i><code>aipage guide</code></p>
<p><i>AI</i><code>aipage check 周报.html</code></p>
<p class="dim">第 18 行：高亮块里不能放图片</p>
<p><i>AI</i><code>aipage push 周报.html</code></p>
<p class="dim">已保存，可以在浏览器里看了</p>
<p><i>你</i>转成飞书文档</p>
<p><i>AI</i><code>aipage publish 周报.html</code></p>
<p class="done">https://….feishu.cn/docx/…</p>
    </div>
  </section>
  <section class="ai-ways">
    <div>
      <h2>能运行命令的 AI</h2>
      <p>Claude Code、Cursor 这类。装好命令行工具，AI 自己会检查、保存和转换。</p>
      <h3>先安装</h3>${copyable(opts.installCommand)}
      <p class="fine">需要 Node.js 20.11 或更高版本。更新时重新运行一次。</p>
      ${!opts.local && html`<h3>再登录</h3>${copyable(opts.loginCommand)}<p class="fine">浏览器会打开确认页面，核对代码后点「允许」。</p>`}
      <h3>然后告诉 AI</h3>${copyable('用 aipage 写一篇文档，先运行 aipage guide 看写作说明。')}
      <p class="fine">后面接上你的要求。</p>
    </div>
    <div>
      <h2>只能聊天的 AI</h2>
      <p>不用安装任何东西。</p>
      <h3>先复制写作说明，发给 AI</h3>
      <p><button type="button" class="button button-primary" data-copy-guide>复制写作说明</button></p>
      <h3>再告诉它要写什么</h3>
      <p class="fine">它会给出一份完整的 HTML。</p>
      <h3>最后粘贴到新文档里保存</h3>
      <p><button type="button" class="button" data-new>新建文档</button></p>
    </div>
  </section>
  <p class="toast" id="toast" role="status"></p>
  <p class="page-error" id="page-error" role="alert"></p>
</main>`,
  })
}
