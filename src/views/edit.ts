import type { Doc } from '../db.ts'
import { toMarkdown } from '../format/markdown.ts'
import { PALETTES } from '../format/palettes.ts'
import { STYLES } from '../free/presets.ts'
import { html, raw } from '../lib/html.ts'
import { icon, layout, type Theme, themeButton } from './layout.ts'

const options = (list: { name: string; label: string }[], current: string) =>
  list.map((x) => html`<option value="${x.name}" ${x.name === current && 'selected'}>${x.label}</option>`)

/** 工具栏。data-md 是插入的写法，由 editor.js 解释：| 是光标位置，开头的 ^ 表示作用于整行 */
const TOOLS: [string, string, string][][] = [
  [['标题', '^## ', '把这一行变成标题'], ['加粗', '**|**', '⌘B'], ['斜体', '*|*', '⌘I']],
  [['列表', '^- ', '项目列表'], ['编号', '^1. ', '编号列表'], ['待办', '^- [ ] ', '待办事项'], ['引用', '^> ', '引用']],
  [['链接', '[|](https://)', '⌘K'], ['表格', '\n| 列一 | 列二 |\n| --- | --- |\n| | |\n', '插入表格'], ['高亮块', '\n::: 💡 blue\n|\n:::\n', '放读者必须看到的内容'], ['折叠', '\n::: details 标题\n|\n:::\n', '默认收起的内容'], ['分栏', '\n::: grid 50 50\n|\n+++\n\n:::\n', '左右两栏']],
  [['代码', '\n```js\n|\n```\n', '代码块'], ['流程图', '\n```mermaid\ngraph LR\n  A[开始] --> B[结束]|\n```\n', '用 Mermaid 画图'], ['公式', '$|$', 'LaTeX 公式']],
]

export function editPage(opts: { doc: Doc; theme: Theme; view: 'md' | 'html' }): string {
  const { doc } = opts
  const text = doc.mode === 'feishu' ? toMarkdown(doc.html) : null
  const view = text ? opts.view : 'html'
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
  ${text && html`<div class="editor-view" role="radiogroup" aria-label="编辑方式">${[['md', 'Markdown'], ['html', 'HTML']].map(([value, label]) => html`<label><input type="radio" name="view" value="${value}" ${value === view && 'checked'}><span>${label}</span></label>`)}</div>`}
  ${doc.mode === 'free'
    ? html`<label class="editor-look">风格<select id="look" name="style"><option value="">不使用预设</option>${options(STYLES, doc.style)}</select></label>`
    : html`<label class="editor-look">配色<select id="look" name="palette">${options(PALETTES, doc.style)}</select></label>`}
  <label class="bar-button" title="插入图片或附件">${icon('file')}<span>插入文件</span><input type="file" id="insert-file" multiple hidden></label>
  ${themeButton}
  <button type="button" class="button button-primary" id="save">保存</button>
</header>
<div class="editor-tabs" role="tablist"><button type="button" role="tab" data-tab="source" aria-selected="true">编辑</button><button type="button" role="tab" data-tab="preview" aria-selected="false">预览</button></div>
<main class="editor-main" data-tab="source" data-id="${doc.id}" data-mode="${doc.mode}" data-view="${view}">
  ${text && html`<section class="editor-md" aria-label="Markdown">
    <div class="md-tools" role="toolbar" aria-label="插入内容">${TOOLS.map((group) => html`<span>${group.map(([label, md, hint]) => html`<button type="button" data-md="${md}" title="${hint}">${label}</button>`)}</span>`)}</div>
    <div class="md-page" id="md-page">
      <input class="md-title" id="md-title" value="${text.title}" placeholder="文档标题" aria-label="文档标题" autocomplete="off" spellcheck="false">
      <div class="md-text"><pre id="md-paint" aria-hidden="true"></pre><textarea id="md" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="从这里开始写" aria-label="正文，Markdown 格式">${raw('\n')}${text.markdown}</textarea></div>
    </div>
    <div class="editor-problems" aria-live="polite"></div>
    <script type="application/json" id="md-parts">${raw(JSON.stringify(text.parts).replace(/</g, '\\u003c'))}</script>
  </section>`}
  <section class="editor-source" aria-label="源码">
    <div class="editor-code"><pre class="editor-lines" id="lines" aria-hidden="true"></pre><div class="editor-text"><pre id="paint" aria-hidden="true"></pre><textarea id="source" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" aria-label="HTML 源码">${raw('\n')}${doc.html}</textarea></div></div>
    <div class="editor-problems" aria-live="polite"></div>
  </section>
  <iframe class="editor-preview" id="preview" title="预览" src="/d/${doc.id}/raw?draft=1" ${doc.mode === 'free' && raw('sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals"')}></iframe>
</main>`,
  })
}
