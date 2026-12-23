import type { Doc } from '../db.ts'
import { PALETTES } from '../format/palettes.ts'
import { STYLES } from '../free/presets.ts'
import { html, raw } from '../lib/html.ts'
import { icon, layout, type Theme, themeButton } from './layout.ts'

const options = (list: { name: string; label: string }[], current: string) =>
  list.map((x) => html`<option value="${x.name}" ${x.name === current && 'selected'}>${x.label}</option>`)

export function editPage(opts: { doc: Doc; theme: Theme }): string {
  const { doc } = opts
  return layout({
    title: `编辑 ${doc.title}`,
    theme: opts.theme,
    bodyClass: 'editor',
    head: raw('<script src="/static/editor.js" defer></script>'),
    body: html`
<header class="editor-bar">
  <a class="icon-button" href="/d/${doc.id}/" aria-label="返回阅读" title="返回阅读">${icon('back')}</a>
  <h1 id="editor-title">${doc.title}</h1>
  <span class="editor-state" id="editor-state" role="status"></span>
  ${doc.mode === 'free'
    ? html`<label class="editor-look">风格<select id="look" name="style"><option value="">不使用预设</option>${options(STYLES, doc.style)}</select></label>`
    : html`<label class="editor-look">配色<select id="look" name="palette">${options(PALETTES, doc.style)}</select></label>`}
  <label class="bar-button" title="插入图片或附件">${icon('file')}<span>插入文件</span><input type="file" id="insert-file" multiple hidden></label>
  ${themeButton}
  <button type="button" class="button button-primary" id="save">保存</button>
</header>
<div class="editor-tabs" role="tablist"><button type="button" role="tab" data-tab="source" aria-selected="true">源码</button><button type="button" role="tab" data-tab="preview" aria-selected="false">预览</button></div>
<main class="editor-main" data-tab="source" data-id="${doc.id}" data-mode="${doc.mode}">
  <section class="editor-source" aria-label="源码">
    <div class="editor-code"><pre class="editor-lines" id="lines" aria-hidden="true"></pre><div class="editor-text"><pre id="paint" aria-hidden="true"></pre><textarea id="source" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" aria-label="HTML 源码">${raw('\n')}${doc.html}</textarea></div></div>
    <div class="editor-problems" id="problems" aria-live="polite"></div>
  </section>
  <iframe class="editor-preview" id="preview" title="预览" src="/d/${doc.id}/raw?draft=1" ${doc.mode === 'free' && raw('sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals"')}></iframe>
</main>`,
  })
}
