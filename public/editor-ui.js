// 编辑器的菜单和工具条：选中文字时的工具条、“/” 菜单、段落左边的拖动手柄、表格工具条，以及各种小面板
import { Fragment } from 'prosemirror-model'
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from 'prosemirror-state'
import { addColumnAfter, addColumnBefore, addRowAfter, addRowBefore, CellSelection, deleteColumn, deleteRow, deleteTable, isInTable, mergeCells, selectedRect, splitCell, toggleHeaderColumn, toggleHeaderRow } from 'prosemirror-tables'
import { allowed, allowedIn, ancestor, covered, inData, insertBlock, ITEMS, NEW, setAlign, setTint, toCallout, toCode, toggle, toHeading, toList, toQuote, toText } from './editor-commands.js'
import { schema } from './editor-schema.js'
import { codeOf, drawFormula, el, kindOf } from './editor-views.js'

const n = schema.nodes
const m = schema.marks
const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max))
const BAR = 62 // 顶部栏的高度

// ───────────────────────── 浮层 ─────────────────────────

const layer = el('div', { class: 'ed-ui' })
/** 点浮层里的按钮时，不要让正文失去选中 */
layer.addEventListener('mousedown', (e) => e.target.closest('input, textarea, select, [draggable]') || e.preventDefault())

/** 放在 anchor 旁边，放不下就换到另一侧 */
function place(dom, anchor, { side = 'bottom', gap = 8, align = 'start' } = {}) {
  const box = anchor.getBoundingClientRect?.() ?? anchor
  const { offsetWidth: width, offsetHeight: height } = dom
  const below = box.bottom + gap
  const above = box.top - gap - height
  const top = side === 'top' ? (above > BAR ? above : below) : below + height < innerHeight || above < BAR ? below : above
  const left = align === 'center' ? (box.left + box.right - width) / 2 : box.left
  dom.style.top = `${clamp(top, BAR + 4, innerHeight - height - 8)}px`
  dom.style.left = `${clamp(left, 8, innerWidth - width - 8)}px`
}

let opened
/** 同时只开一个面板。点外面或按 Esc 关闭 */
function panel(anchor, content, { className = '', onClose, ...options } = {}) {
  opened?.close()
  const dom = el('div', { class: `ed-panel ${className}` }, content)
  const events = new AbortController()
  const { signal } = events
  const handle = {
    dom,
    close() {
      if (opened !== handle) return
      opened = undefined
      events.abort()
      dom.remove()
      onClose?.()
    },
  }
  opened = handle
  layer.append(dom)
  place(dom, anchor, options)
  addEventListener('mousedown', (e) => !dom.contains(e.target) && !anchor.contains?.(e.target) && handle.close(), { signal, capture: true })
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing) return
    e.preventDefault()
    e.stopPropagation()
    handle.close()
  }, { signal, capture: true })
  addEventListener('scroll', () => (anchor.isConnected === false ? handle.close() : place(dom, anchor, options)), { signal, capture: true, passive: true })
  return handle
}

/** 一行输入框加确定按钮 */
function form(anchor, { value = '', placeholder = '', type = 'text', submit = '确定', onSubmit, extra = [] }) {
  const input = el('input', { type, value, placeholder, spellcheck: 'false', autocomplete: 'off' })
  const dom = el('form', { class: 'ed-form' }, input, ...extra, el('button', { type: 'submit' }, submit))
  const handle = panel(anchor, dom)
  dom.addEventListener('submit', (e) => {
    e.preventDefault()
    handle.close()
    onSubmit(input.value.trim())
  })
  input.focus()
  input.select()
  return handle
}

const button = (label, title, run, attrs = {}) => el('button', { type: 'button', title, 'aria-label': title, onclick: run, ...attrs }, label)
const divider = () => el('i', { class: 'ed-line' })
const svg = (path) => {
  const box = document.createElement('template')
  box.innerHTML = `<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`
  return box.content.firstChild
}
const ALIGN_ICONS = ['<path d="M3 5h14M3 10h9M3 15h12"/>', '<path d="M3 5h14M5.500 10h9M4 15h12"/>', '<path d="M3 5h14M8 10h9M5 15h12"/>']
const LINK_ICON = '<path d="M8.500 11.500a3 3 0 0 0 4.300 0l2.700-2.700a3 3 0 0 0-4.300-4.300l-1 1M11.500 8.500a3 3 0 0 0-4.300 0l-2.700 2.700a3 3 0 0 0 4.300 4.300l1-1"/>'

export const normalUrl = (text) => {
  const url = /^(https?:|mailto:|tel:|lark:|feishu:|#)/i.test(text) ? text : /^[^\s@]+@[^\s@]+\.\w+$/.test(text) ? `mailto:${text}` : `https://${text}`
  return url.startsWith('#') || URL.canParse(url) ? url : ''
}

// ───────────────────────── 能放的内容 ─────────────────────────

const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const today = () => {
  const now = new Date()
  return new Date(now - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
}
const FLOW = 'graph LR\n  A[开始] --> B{判断}\n  B -->|是| C[完成]\n  B -->|否| A'

function pickFile(accept, multiple = true) {
  return new Promise((done) => {
    const input = el('input', { type: 'file', accept, multiple })
    input.addEventListener('change', () => done([...input.files]))
    input.click()
  })
}

/** node 用来判断这里能不能放；convert 的可以把现有的文字转成它 */
const BLOCKS = [
  { label: '正文', icon: 'T', words: 'text zhengwen paragraph', node: 'paragraph', convert: true, run: (view) => apply(view, toText) },
  ...[1, 2, 3, 4].map((level) => ({ label: `标题 ${level}`, icon: `H${level}`, words: `h${level} heading biaoti`, node: 'heading', convert: true, run: (view) => apply(view, toHeading(level)) })),
  { label: '项目列表', icon: '•', words: 'ul bullet list liebiao wuxu 无序', node: 'bullet_list', convert: true, run: (view) => apply(view, toList('bullet_list')) },
  { label: '编号列表', icon: '1.', words: 'ol ordered number list bianhao youxu 有序', node: 'ordered_list', convert: true, run: (view) => apply(view, toList('ordered_list')) },
  { label: '待办', icon: '☑', words: 'todo task checkbox daiban renwu 任务', node: 'todo_list', convert: true, run: (view) => apply(view, toList('todo_list')) },
  { label: '引用', icon: '”', words: 'quote yinyong', node: 'blockquote', convert: true, run: (view) => apply(view, toQuote) },
  { label: '高亮块', icon: '💡', words: 'callout gaoliang tishi 提示', node: 'callout', convert: true, run: (view) => apply(view, toCallout) },
  { label: '代码', icon: '</>', words: 'code daima', node: 'code_block', convert: true, run: (view) => apply(view, toCode) },
  { label: '图片', icon: '▣', words: 'image picture img tupian', node: 'image', run: async (view, tools) => tools.upload(view, await pickFile('image/*')) },
  { label: '表格', icon: '▦', words: 'table biaoge', node: 'table', run: (view) => insertBlock(view, NEW.table()) },
  { label: '分栏', icon: '▥', words: 'grid column fenlan 两栏', node: 'grid', run: (view) => insertBlock(view, NEW.grid(2)) },
  { label: '三栏', icon: '▥', words: 'grid column fenlan 分栏', node: 'grid', run: (view) => insertBlock(view, NEW.grid(3)) },
  { label: '折叠', icon: '▸', words: 'details toggle zhedie', node: 'details', run: (view) => insertBlock(view, NEW.details()) },
  { label: '分割线', icon: '—', words: 'hr divider fengexian', node: 'divider', run: (view) => insertBlock(view, n.divider.create()) },
  { label: '流程图', icon: '◇', words: 'mermaid diagram flow liuchengtu 画板', node: 'board', run: (view, tools) => insertEmbed(view, tools, `<whiteboard type="mermaid">${escapeHtml(FLOW)}</whiteboard>`, true) },
  { label: '公式', icon: '∑', words: 'math latex equation gongshi', inline: true, run: (view) => view.dispatch(view.state.tr.replaceSelectionWith(n.equation.create())) },
  { label: '日期', icon: '⏱', words: 'date time riqi shijian', inline: true, run: async (view, tools) => {
    const [paragraph] = await tools.fragment(`<p><time datetime="${today()}"></time></p>`)
    view.dispatch(view.state.tr.replaceSelectionWith(schema.nodeFromJSON(paragraph.content[0])).insertText(' '))
    view.focus()
  } },
  { label: '附件', icon: '⎙', words: 'file attachment video fujian 视频 音频', node: 'file', run: async (view, tools) => tools.upload(view, await pickFile(''), undefined, true) },
  { label: '电子表格', icon: 'fx', words: 'sheet excel dianzi 公式', node: 'table', run: (view) => insertBlock(view, NEW.sheet()) },
  { label: '多维表格', icon: '⊞', words: 'base bitable duowei', node: 'base', run: (view) => insertBlock(view, NEW.base()) },
  { label: '内嵌网页', icon: '⧉', words: 'iframe embed neiqian bilibili figma', node: 'iframe', run: (view, tools) => {
    const at = view.coordsAtPos(view.state.selection.from)
    form(at, { placeholder: '哔哩哔哩、Figma、CodePen 等网页地址', onSubmit: (url) => url && insertEmbed(view, tools, `<iframe src="${escapeHtml(normalUrl(url))}"></iframe>`) })
  } },
]

function apply(view, command) {
  command(view.state, view.dispatch, view)
  view.focus()
}
async function insertEmbed(view, tools, html, edit = false) {
  const nodes = (await tools.fragment(html)).map((json) => schema.nodeFromJSON(json))
  if (!nodes.length) return tools.say('这个地址不能用')
  insertBlock(view, nodes)
  if (!edit) return
  const pos = view.state.selection.$from.before() - nodes[0].nodeSize
  if (view.state.doc.nodeAt(pos)?.type === n.embed) tools.ui.editEmbed(view, pos)
}

/** 菜单里的一项 */
const entry = ({ icon, label }, run, attrs) => el('button', { type: 'button', class: 'ed-entry', onclick: run, ...attrs }, el('i', { 'aria-hidden': 'true' }, icon), label)

// ───────────────────────── “/” 菜单 ─────────────────────────

const slashKey = new PluginKey('slash')
function queryOf(state) {
  const { $from, empty } = state.selection
  if (!empty || $from.parent.type.spec.code || $from.parent.type === n.title || inData(state)) return null
  const text = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc')
  const [, , query] = text.match(/(^|\s)\/([^\s/]{0,12})$/) ?? text.match(/^()、([^\s、]{0,12})$/) ?? []
  return query === undefined ? null : { from: $from.pos - query.length - 1, query: query.toLowerCase() }
}

function slashPlugin(tools) {
  let items = []
  let active = 0
  const menu = el('div', { class: 'ed-panel ed-menu', role: 'listbox', hidden: true })
  const choose = (view, item) => {
    const { from } = slashKey.getState(view.state)
    view.dispatch(view.state.tr.delete(from, view.state.selection.from).setMeta(slashKey, 'close'))
    item.run(view, tools)
  }
  const mark = () => {
    ;[...menu.children].forEach((dom, i) => dom.setAttribute('aria-selected', String(i === active)))
    menu.children[active]?.scrollIntoView({ block: 'nearest' })
  }
  return new Plugin({
    key: slashKey,
    state: {
      init: () => null,
      apply(tr, previous, old, state) {
        if (tr.getMeta(slashKey) === 'close' || tr.getMeta('history$')) return null
        const next = queryOf(state)
        if (!next) return null
        if (previous) return next.from === tr.mapping.map(previous.from, -1) ? next : null
        // 刚刚输入了 / 才打开，光标移过去不算
        return tr.docChanged && !next.query && state.doc.content.size > old.doc.content.size ? next : null
      },
    },
    view: () => {
      layer.append(menu)
      return {
        update(view, old) {
          const now = slashKey.getState(view.state)
          const before = slashKey.getState(old)
          if (!now) {
            menu.hidden = true
            return
          }
          if (before?.query !== now.query || menu.hidden) {
            items = BLOCKS.filter((b) => (b.inline || allowed(view.state, b.node)) && (b.label.toLowerCase().replace(/\s/g, '').includes(now.query) || b.words.split(' ').some((w) => w.startsWith(now.query))))
            active = 0
            menu.replaceChildren(...items.map((item, i) => entry(item, () => choose(view, item), { role: 'option', onmousemove: () => active !== i && ((active = i), mark()) })))
            mark()
          }
          menu.hidden = !items.length
          if (!menu.hidden) place(menu, view.coordsAtPos(now.from))
        },
        destroy: () => menu.remove(),
      }
    },
    props: {
      handleKeyDown(view, e) {
        if (menu.hidden || !slashKey.getState(view.state)) return false
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
          mark()
          return true
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          choose(view, items[active])
          return true
        }
        if (e.key === 'Escape') {
          view.dispatch(view.state.tr.setMeta(slashKey, 'close'))
          return true
        }
        return false
      },
      handleDOMEvents: {
        blur(view) {
          if (slashKey.getState(view.state)) view.dispatch(view.state.tr.setMeta(slashKey, 'close'))
          return false
        },
      },
    },
  })
}

// ───────────────────────── 选中时的工具条 ─────────────────────────

const typeName = (state) => {
  const { $from } = state.selection
  const list = ancestor($from, (node) => node.type.name in ITEMS)
  if ($from.parent.type === n.heading || ($from.parent.type === n.summary && $from.parent.attrs.level)) return `标题 ${$from.parent.attrs.level}`
  return { bullet_list: '项目列表', ordered_list: '编号列表', todo_list: '待办' }[list?.node.type.name] ?? '正文'
}
/** 光标所在的整个链接 */
function linkAround(state) {
  const { $from } = state.selection
  const mark = m.link.isInSet($from.marks()) ?? m.link.isInSet($from.nodeAfter?.marks ?? [])
  if (!mark) return undefined
  let range
  $from.parent.forEach((node, offset) => {
    if (!mark.isInSet(node.marks)) return
    const start = $from.start() + offset
    if (range?.to === start) range.to += node.nodeSize
    else if (!range || range.to < $from.pos) range = { from: start, to: start + node.nodeSize }
  })
  return { mark, ...range }
}

function tintPanel(anchor, view) {
  const swatches = (name, prefix, count) =>
    el('div', { class: 'ed-tints' }, ...Array.from({ length: count + 1 }, (_, c) =>
      el('button', { type: 'button', class: c ? `${prefix}-${c}` : 'is-none', title: c ? '' : '不用颜色', onclick: () => {
        handle.close()
        apply(view, setTint(name, c))
      } }, prefix === 'fc' ? 'A' : '')))
  const handle = panel(anchor, el('div', {}, el('p', {}, '文字颜色'), swatches('color', 'fc', 7), el('p', {}, '底色'), swatches('highlight', 'bg', 15)))
}

function typePanel(anchor, view) {
  const now = typeName(view.state)
  const items = BLOCKS.filter((b) => b.convert)
  const handle = panel(anchor, el('div', { class: 'ed-menu' }, ...items.map((item) => entry(item, () => {
    handle.close()
    item.run(view)
  }, { 'aria-current': item.label === now }))))
}

function linkPanel(view, anchor) {
  const around = linkAround(view.state)
  const { from, to, empty } = view.state.selection
  const range = empty && around ? around : { from, to }
  form(anchor ?? view.coordsAtPos(range.from), {
    value: around?.mark.attrs.href ?? '', placeholder: '粘贴或输入链接',
    onSubmit(text) {
      const href = text && normalUrl(text)
      const { tr } = view.state
      if (range.from === range.to) {
        if (href) tr.insert(range.from, schema.text(text, [m.link.create({ href })]))
      } else {
        tr.removeMark(range.from, range.to, m.link)
        if (href) tr.addMark(range.from, range.to, m.link.create({ href }))
      }
      view.dispatch(tr)
      view.focus()
    },
  })
}
export const editLink = (state, _dispatch, view) => {
  if (!view || state.selection.$from.parent.type.spec.code || state.selection.$from.parent.type === n.title) return false
  linkPanel(view)
  return true
}

function toolbarPlugin(tools) {
  const bar = el('div', { class: 'ed-bar', role: 'toolbar', hidden: true })
  let pressed = false
  let shown = ''

  const marks = [['B', '加粗 ⌘B', m.strong, 'b'], ['I', '斜体 ⌘I', m.em, 'i'], ['U', '下划线 ⌘U', m.underline, 'u'], ['S', '删除线 ⌘⇧X', m.strike, 's'], ['</>', '行内代码 ⌘E', m.code, 'code']]
  function textBar(view) {
    const { state } = view
    const { $from } = state.selection
    const on = (type) => covered(state, type)
    const align = $from.parent.attrs.align || 1
    const type = button(`${typeName(state)} ▾`, '转换格式', () => typePanel(type, view), { class: 'ed-type' })
    const tint = button('A', '颜色', () => tintPanel(tint, view), { class: 'ed-tint' })
    return [
      type, divider(),
      ...marks.map(([label, title, mark, tag]) => button(el(tag, {}, label), title, () => apply(view, toggle(mark)), { 'aria-pressed': String(on(mark)) })),
      tint,
      button(svg(LINK_ICON), '链接 ⌘K', () => linkPanel(view, bar), { 'aria-pressed': String(on(m.link)) }),
      divider(),
      ...ALIGN_ICONS.map((icon, i) => button(svg(icon), ['左对齐', '居中', '右对齐'][i], () => apply(view, setAlign(i ? i + 1 : 0)), { 'aria-pressed': String(align === i + 1) })),
    ]
  }
  function nodeBar(view, node, pos) {
    const remove = button('删除', '删除', () => {
      view.dispatch(view.state.tr.deleteSelection())
      view.focus()
    })
    if (node.type === n.image) {
      return [
        ...ALIGN_ICONS.map((icon, i) => button(svg(icon), ['左对齐', '居中', '右对齐'][i], () => apply(view, setAlign(i + 1)), { 'aria-pressed': String(node.attrs.align === i + 1) })),
        divider(),
        !node.attrs.caption && button('说明', '添加图片说明', () => view.nodeDOM(pos).querySelector('figcaption').focus()),
        button('替换', '换一张图片', async () => {
          const [file] = await pickFile('image/*', false)
          if (file) tools.replace(view, pos, file)
        }),
        remove,
      ].filter(Boolean)
    }
    const kind = kindOf(node.attrs.source)
    const editable = kind === 'iframe' || kind === 'file' || (kind === 'whiteboard' && !/type="svg"/.test(node.attrs.source.slice(0, 40)))
    return [editable && button('编辑', '编辑', () => tools.ui.editEmbed(view, pos)), remove].filter(Boolean)
  }
  function linkBar(view, { mark, from, to }) {
    const { href } = mark.attrs
    return [
      el('a', { href, target: '_blank', rel: 'noopener noreferrer', class: 'ed-link', title: '打开链接' }, href),
      divider(),
      button('修改', '修改链接', () => linkPanel(view, bar)),
      button('取消链接', '取消链接', () => {
        view.dispatch(view.state.tr.removeMark(from, to, m.link))
        view.focus()
      }),
    ]
  }

  function draw(view) {
    const { selection, doc } = view.state
    const hide = () => {
      bar.hidden = true
      shown = ''
    }
    if (pressed || !(view.hasFocus() || bar.contains(document.activeElement)) || slashKey.getState(view.state) || view.composing) return hide()
    let kind = ''
    let anchor
    let children
    if (selection instanceof NodeSelection && (selection.node.type === n.image || selection.node.type === n.embed)) {
      kind = 'node'
      anchor = view.nodeDOM(selection.from)
      children = () => nodeBar(view, selection.node, selection.from)
    } else if (selection instanceof TextSelection && !selection.empty && !inData(view.state) && selection.$from.parent.inlineContent && !selection.$from.parent.type.spec.code && selection.$to.parent.type !== n.title && doc.textBetween(selection.from, selection.to, ' ', ' ').length) {
      kind = 'text'
      const [a, b] = [view.coordsAtPos(selection.from), view.coordsAtPos(selection.to, -1)]
      anchor = { top: a.top, bottom: b.bottom, left: a.top === b.top ? a.left : Math.min(a.left, b.left), right: a.top === b.top ? b.right : Math.max(a.right, b.right) }
      children = () => textBar(view)
    } else if (selection.empty && !inData(view.state)) {
      const link = linkAround(view.state)
      if (!link) return hide()
      kind = 'link'
      const [a, b] = [view.coordsAtPos(link.from), view.coordsAtPos(link.to, -1)]
      anchor = { top: a.top, bottom: b.bottom, left: a.left, right: b.right }
      children = () => linkBar(view, link)
    } else return hide()
    // 选中的范围和格式没有变时不重画，否则打开的面板会失去位置
    const key = `${kind}${selection.from}-${selection.to}${kind === 'node' ? JSON.stringify([selection.node.attrs.align, Boolean(selection.node.attrs.caption)]) : ''}`
    if (key !== shown || view.state.doc !== draw.doc) {
      bar.replaceChildren(...children())
      shown = key
      draw.doc = view.state.doc
    }
    bar.hidden = false
    place(bar, anchor, { side: kind === 'link' ? 'bottom' : 'top', align: kind === 'link' ? 'start' : 'center' })
  }

  return new Plugin({
    view(view) {
      layer.append(bar)
      const events = new AbortController()
      const { signal } = events
      const later = () => requestAnimationFrame(() => view.isDestroyed || draw(view))
      view.dom.addEventListener('mousedown', () => {
        pressed = true
        bar.hidden = true
      }, { signal })
      addEventListener('mouseup', () => {
        if (!pressed) return
        pressed = false
        later()
      }, { signal, capture: true })
      view.dom.addEventListener('focus', later, { signal })
      view.dom.addEventListener('blur', () => setTimeout(later, 50), { signal })
      addEventListener('scroll', () => bar.hidden || draw(view), { signal, passive: true })
      return {
        update: () => draw(view),
        destroy() {
          events.abort()
          bar.remove()
        },
      }
    },
  })
}

// ───────────────────────── 表格工具条 ─────────────────────────

const FIELDS = { text: '文字', number: '数字', select: '单选', 'multi-select': '多选', date: '日期', checkbox: '勾选', url: '链接', phone: '电话', email: '邮箱', progress: '进度', currency: '货币', rating: '评分' }
const PRIMARY = ['text', 'number', 'date', 'url', 'phone']

function tablePlugin() {
  const bar = el('div', { class: 'ed-bar ed-table-bar', role: 'toolbar', 'aria-label': '表格', hidden: true })
  let shown = ''
  function draw(view) {
    const { state } = view
    if (!isInTable(state) || !(view.hasFocus() || bar.contains(document.activeElement))) {
      bar.hidden = true
      shown = ''
      return
    }
    const rect = selectedRect(state)
    const { kind } = rect.table.attrs
    const dom = view.nodeDOM(rect.tableStart - 1)
    const cells = state.selection instanceof CellSelection
    const canMerge = cells && kind !== 'base' && mergeCells(state)
    const canSplit = kind !== 'base' && splitCell(state)
    const head = rect.table.nodeAt(rect.map.map[rect.left])
    const key = JSON.stringify([rect.tableStart, kind, canMerge, canSplit, kind === 'base' && [rect.left, head?.attrs.field]])
    if (key !== shown) {
      shown = key
      const act = (label, title, command) => button(label, title, () => apply(view, command))
      const field = kind === 'base' && el('select', { 'aria-label': '这一列的类型', title: '这一列的类型', onchange: (e) => {
        const now = selectedRect(view.state)
        view.dispatch(view.state.tr.setNodeAttribute(now.tableStart + now.map.map[now.left], 'field', e.target.value))
        view.focus()
      } }, ...Object.entries(FIELDS).filter(([name]) => rect.left || PRIMARY.includes(name)).map(([name, label]) => el('option', { value: name, selected: name === (head?.attrs.field || 'text') }, label)))
      bar.replaceChildren(...[
        field, field && divider(),
        act('上方加行', '在上方加一行', addRowBefore), act('下方加行', '在下方加一行', addRowAfter), act('左边加列', '在左边加一列', addColumnBefore), act('右边加列', '在右边加一列', addColumnAfter),
        divider(),
        act('删除行', '删除选中的行', deleteRow), act('删除列', '删除选中的列', deleteColumn),
        (canMerge || canSplit) && divider(),
        canMerge && act('合并', '合并选中的单元格', mergeCells), canSplit && act('拆分', '拆开合并的单元格', splitCell),
        !kind && divider(), !kind && act('标题行', '第一行作为标题', toggleHeaderRow), !kind && act('标题列', '第一列作为标题', toggleHeaderColumn),
        divider(), act('删除表格', '删除整个表格', deleteTable),
      ].filter(Boolean))
    }
    const box = dom.getBoundingClientRect()
    bar.hidden = box.bottom < BAR + 60 || box.top > innerHeight - 20
    if (bar.hidden) return
    // 表格很长时停在顶部栏下面
    bar.style.top = `${Math.max(BAR + 6, box.top - bar.offsetHeight - 6)}px`
    bar.style.left = `${clamp(box.left, 8, innerWidth - bar.offsetWidth - 8)}px`
  }
  return new Plugin({
    view(view) {
      layer.append(bar)
      const events = new AbortController()
      const later = () => setTimeout(() => view.isDestroyed || draw(view), 50)
      for (const type of ['focus', 'blur']) view.dom.addEventListener(type, later, { signal: events.signal })
      addEventListener('scroll', () => bar.hidden && !isInTable(view.state) ? undefined : draw(view), { signal: events.signal, passive: true })
      return {
        update: () => draw(view),
        destroy() {
          events.abort()
          bar.remove()
        },
      }
    },
  })
}

// ───────────────────────── 段落左边的手柄 ─────────────────────────

/** 鼠标所在的段落。表格、高亮块和引用当成一个整体，分栏和折叠里的各算各的 */
function blockAt(view, x, y) {
  const box = view.dom.getBoundingClientRect()
  if (y < box.top || y > box.bottom || x < box.left - 60 || x > box.right + 20) return undefined
  const hit = view.posAtCoords({ left: clamp(x, box.left + 30, box.right - 4), top: y })
  if (!hit) return undefined
  const $pos = view.state.doc.resolve(hit.inside >= 0 ? hit.inside : hit.pos)
  let found
  for (let depth = 0; depth <= $pos.depth; depth++) {
    const parent = $pos.node(depth)
    const node = parent.maybeChild($pos.index(depth))
    if (!node) break
    const { name } = parent.type
    if (name === 'doc' || name === 'column' || name === 'nest' || name in ITEMS) found = { node, pos: $pos.posAtIndex($pos.index(depth), depth), parent }
    else if (!['grid', 'details', 'list_item', 'todo_item'].includes(name)) break
  }
  return found && found.node.type !== n.title ? found : undefined
}

/** 拖到 (x, y) 时的落点。放不进去的地方往外找一层，例如分栏不能放进另一个分栏 */
function dropAt(view, { node, pos }, x, y) {
  const { doc } = view.state
  let found = blockAt(view, x, y)
  const isItem = node.type.name.endsWith('_item')
  while (found) {
    const { name } = found.parent.type
    const fits = name in ITEMS ? isItem : allowedIn(name, isItem ? 'bullet_list' : node.type === n.table && node.attrs.kind === 'base' ? 'base' : node.type.name)
    if (fits) break
    const $at = doc.resolve(found.pos)
    // 从列表或分栏里出来，看它所在的那一整块
    const depth = $at.depth - (name === 'column' || name === 'nest' ? 1 : 0)
    if (depth < 1) return undefined
    found = { node: $at.node(depth), pos: $at.before(depth), parent: $at.node(depth - 1) }
  }
  if (!found || (found.pos >= pos && found.pos < pos + node.nodeSize)) return undefined
  const box = view.nodeDOM(found.pos).getBoundingClientRect()
  const before = y < box.top + box.height / 2
  return { pos: before ? found.pos : found.pos + found.node.nodeSize, top: before ? box.top - 4 : box.bottom + 4, left: box.left, width: box.width }
}

function moveBlock(view, { node, pos, parent }, to) {
  const { tr, doc } = view.state
  const target = doc.resolve(to).parent
  const isItem = node.type.name.endsWith('_item')
  // 列表项放进另一种列表时跟着变，放到列表外面时带上自己的列表
  let next = node
  if (isItem) next = target.type.name in ITEMS ? ITEMS[target.type.name].create(target.type === n.todo_list ? { done: Boolean(node.attrs.done) } : null, node.content) : parent.type.create(null, node)
  tr.insert(to, next)
  const from = tr.mapping.map(pos)
  const $from = tr.doc.resolve(from)
  if ($from.parent.childCount > 1) tr.delete(from, from + node.nodeSize)
  else if (isItem) tr.delete($from.before(), $from.after())
  else tr.replaceWith(from, from + node.nodeSize, n.paragraph.create())
  const at = to > pos ? tr.mapping.slice(1).map(to) : to
  view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(at + 1))))
  view.focus()
}

function handlePlugin(tools) {
  const grip = el('button', { type: 'button', class: 'ed-grip', draggable: 'true', 'aria-label': '拖动或点击', title: '拖动可以移动，点击打开菜单', hidden: true }, svg('<g fill="currentColor" stroke="none"><circle cx="7.500" cy="5" r="1.400"/><circle cx="12.500" cy="5" r="1.400"/><circle cx="7.500" cy="10" r="1.400"/><circle cx="12.500" cy="10" r="1.400"/><circle cx="7.500" cy="15" r="1.400"/><circle cx="12.500" cy="15" r="1.400"/></g>'))
  const line = el('i', { class: 'ed-drop', hidden: true })
  let target
  let moving
  let busy = false

  function show(view, found) {
    target = found
    const dom = found && view.nodeDOM(found.pos)
    grip.hidden = !dom?.getBoundingClientRect
    if (grip.hidden) return
    const box = dom.getBoundingClientRect()
    const isItem = found.node.type === n.list_item
    const line = Number.parseFloat(getComputedStyle(dom.querySelector?.('p, h1, h2, h3, h4, h5, h6') ?? dom).lineHeight) || 26
    const text = found.node.isTextblock || isItem || found.node.type === n.todo_item || found.node.type === n.details
    grip.style.top = `${box.top + (text ? (line - 24) / 2 : 4)}px`
    grip.style.left = `${box.left - (isItem ? 48 : found.node.type === n.details ? 42 : 28)}px`
  }

  function menu(view) {
    const { node, pos, parent } = target
    const $pos = view.state.doc.resolve(pos)
    const text = node.isTextblock || node.type.name.endsWith('_item')
    const close = (run) => () => {
      handle.close()
      run()
      view.focus()
    }
    const add = (label, run) => el('button', { type: 'button', class: 'ed-row', onclick: close(run) }, label)
    const inside = () => view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(pos + 1))))
    const rows = [
      add('在下方加一段', () => {
        const item = node.type.name.endsWith('_item')
        const end = pos + node.nodeSize
        const { tr } = view.state
        tr.insert(end, item ? node.type.create(null, n.paragraph.create()) : n.paragraph.create())
        view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(end + 1))).scrollIntoView())
      }),
      add('复制一份', () => view.dispatch(view.state.tr.insert(pos + node.nodeSize, node))),
      node.type === n.details && add(node.attrs.open ? '阅读时默认收起' : '阅读时默认展开', () => view.dispatch(view.state.tr.setNodeAttribute(pos, 'open', !node.attrs.open))),
    ]
    if (parent.type === n.column) {
      const grid = $pos.node(-1)
      const at = $pos.before(-1)
      const resize = (columns) => {
        const kept = columns.map((c, i) => c.type.create({ ratio: Math.floor(100 / columns.length) + (i < 100 % columns.length ? 1 : 0) }, c.content))
        view.dispatch(view.state.tr.replaceWith(at, at + grid.nodeSize, kept.length > 1 ? grid.copy(Fragment.from(kept)) : kept[0].content))
      }
      const columns = Array.from({ length: grid.childCount }, (_, i) => grid.child(i))
      if (columns.length < 5) rows.push(add('右边加一栏', () => resize(columns.toSpliced($pos.index(-1) + 1, 0, n.column.create(null, n.paragraph.create())))))
      rows.push(add('删除这一栏', () => resize(columns.toSpliced($pos.index(-1), 1))))
      rows.push(add('删除整个分栏', () => view.dispatch(view.state.tr.delete(at, at + grid.nodeSize))))
    }
    rows.push(add('删除', () => {
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)).deleteSelection())
    }))
    const convert = text && el('div', { class: 'ed-convert' }, ...BLOCKS.filter((b) => b.convert).map((item) => button(item.icon, `转成${item.label}`, close(() => {
      inside()
      item.run(view)
    }))))
    busy = true
    const handle = panel(grip, el('div', { class: 'ed-block-menu' }, ...[convert, ...rows].filter(Boolean)), { onClose: () => (busy = false) })
  }

  return new Plugin({
    view(view) {
      layer.append(grip, line)
      const events = new AbortController()
      const { signal } = events
      let frame
      document.addEventListener('mousemove', (e) => {
        if (busy || e.buttons || grip.contains(e.target) || layer.contains(e.target)) return
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => view.isDestroyed || show(view, blockAt(view, e.clientX, e.clientY)))
      }, { signal, passive: true })
      addEventListener('scroll', () => busy || (grip.hidden = true), { signal, passive: true })
      grip.addEventListener('click', () => (busy ? opened?.close() : menu(view)))
      // 拖动：落在哪一段的上半边就放到它前面，下半边放到后面，落点用一条线标出来
      let drop
      grip.addEventListener('dragstart', (e) => {
        moving = target
        const { dom, text } = view.serializeForClipboard(NodeSelection.create(view.state.doc, moving.pos).content())
        e.dataTransfer.setData('text/html', dom.innerHTML)
        e.dataTransfer.setData('text/plain', text)
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setDragImage(view.nodeDOM(moving.pos), 0, 0)
      })
      const finish = () => {
        moving = drop = undefined
        line.hidden = grip.hidden = true
      }
      document.addEventListener('dragover', (e) => {
        if (!moving) return
        drop = dropAt(view, moving, e.clientX, e.clientY)
        line.hidden = !drop
        if (!drop) return
        e.preventDefault()
        Object.assign(line.style, { top: `${drop.top - 1}px`, left: `${drop.left}px`, width: `${drop.width}px` })
      }, { signal })
      document.addEventListener('drop', (e) => {
        if (!moving) return
        e.preventDefault()
        e.stopPropagation()
        if (drop) moveBlock(view, moving, drop.pos)
        finish()
      }, { signal, capture: true })
      grip.addEventListener('dragend', finish)
      return {
        // 内容变了，记下的位置就不准了
        update(_view, old) {
          if (!busy && old.doc !== view.state.doc) grip.hidden = true
        },
        destroy() {
          events.abort()
          grip.remove()
          line.remove()
        },
      }
    },
  })
}

// ───────────────────────── 小面板 ─────────────────────────

const EMOJI = [...'💡📌📎🎯🚀🔥⭐✅❌❗❓🚨🔔📣📅⏰📝📊📈🔍🔑🔒👍🎉🙏💪🤔😀']
/** 高亮块常用的搭配：浅底色加同色边框 */
const CALLOUTS = [[15, 7], [1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [6, 6]]

export const panels = (tools) => ({
  calloutPanel(anchor, attrs, change) {
    const handle = panel(anchor, el('div', { class: 'ed-callout-panel' },
      el('div', { class: 'ed-emoji' }, ...EMOJI.map((emoji) => el('button', { type: 'button', 'aria-pressed': String(emoji === attrs.emoji), onclick: () => {
        handle.close()
        change({ emoji })
      } }, emoji))),
      el('div', { class: 'ed-tints' }, ...CALLOUTS.map(([bg, border]) => el('button', { type: 'button', class: `callout bg-${bg} bd-${border}`, 'aria-label': '换颜色', onclick: () => change({ bg, border }) })))))
  },

  formulaPanel(anchor, tex, change) {
    const preview = el('div', { class: 'ed-formula' })
    const input = el('textarea', { rows: 2, spellcheck: 'false', placeholder: '输入 LaTeX，例如 E = mc^2' })
    input.value = tex
    const draw = () => drawFormula(preview, input.value.trim() || '\\ ', true)
    let keep = false
    const handle = panel(anchor, el('div', { class: 'ed-code' }, input, preview), { onClose: () => change(keep || input.value.trim() !== tex ? input.value.trim() : tex) })
    input.addEventListener('input', draw)
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
      e.preventDefault()
      keep = true
      handle.close()
    })
    draw()
    input.focus()
    input.select()
  },

  datePanel(anchor, value, change) {
    const day = el('input', { type: 'date', value: value.slice(0, 10), required: true })
    const time = el('input', { type: 'time', value: value.slice(11, 16) })
    const dom = el('form', { class: 'ed-form' }, day, time, el('button', { type: 'submit' }, '确定'))
    const handle = panel(anchor, dom)
    dom.addEventListener('submit', (e) => {
      e.preventDefault()
      handle.close()
      change([day.value, time.value].filter(Boolean).join(' '))
    })
  },

  /** 改图表的代码、内嵌网页的地址或附件的名字。改完的显示内容由服务端给出 */
  editEmbed(view, pos) {
    const { source } = view.state.doc.nodeAt(pos).attrs
    const anchor = view.nodeDOM(pos)
    const kind = kindOf(source)
    const change = async (html) => {
      const [json] = await tools.fragment(html)
      if (json?.type !== 'embed') return tools.say('这个地址不能内嵌')
      // 等结果的时候文档可能变了，按现在的位置放回去
      const at = view.posAtDOM(anchor, 0, -1)
      const now = [at, at - 1].find((p) => view.state.doc.nodeAt(p)?.type === n.embed)
      if (now !== undefined) view.dispatch(view.state.tr.setNodeMarkup(now, null, json.attrs))
    }
    if (kind === 'iframe') return form(anchor, { value: source.match(/src="([^"]*)"/)[1].replace(/&amp;/g, '&'), onSubmit: (url) => url && change(`<iframe src="${escapeHtml(normalUrl(url))}"></iframe>`) })
    if (kind === 'file') {
      const preview = el('input', { type: 'checkbox', checked: /view="preview"/.test(source) })
      const src = source.match(/src="([^"]*)"/)[1]
      return form(anchor, {
        value: new DOMParser().parseFromString(source, 'text/html').querySelector('file').getAttribute('name'), placeholder: '文件名',
        extra: [el('label', {}, preview, '直接播放或预览')],
        onSubmit: (name) => change(`<file src="${src}"${name ? ` name="${escapeHtml(name)}"` : ''}${preview.checked ? ' view="preview"' : ''}></file>`),
      })
    }
    if (kind !== 'whiteboard' || /^<whiteboard type="svg"/.test(source)) return
    const type = source.match(/type="(\w+)"/)[1]
    const input = el('textarea', { rows: 9, spellcheck: 'false', 'aria-label': type === 'mermaid' ? 'Mermaid 代码' : 'PlantUML 代码' })
    input.value = codeOf(source)
    let timer
    const save = () => {
      clearTimeout(timer)
      timer = undefined
      if (input.value.trim()) change(`<whiteboard type="${type}">${escapeHtml(input.value)}</whiteboard>`)
    }
    input.addEventListener('input', () => {
      clearTimeout(timer)
      timer = setTimeout(save, 400)
    })
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return
      e.preventDefault()
      document.execCommand('insertText', false, '  ')
    })
    panel(anchor, el('div', { class: 'ed-code' }, el('p', {}, type === 'mermaid' ? 'Mermaid，改了马上能看到' : 'PlantUML，转成飞书文档后显示为图'), input), { className: 'is-wide', onClose: () => timer && save() })
    input.focus()
  },
})

export function uiPlugins(tools) {
  document.body.append(layer)
  return [slashPlugin(tools), toolbarPlugin(tools), tablePlugin(), handlePlugin(tools)]
}
export function closeUi() {
  opened?.close()
  layer.remove()
}
