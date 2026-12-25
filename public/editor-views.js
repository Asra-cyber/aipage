// 需要自己控制显示的内容：图片、图表、代码、表格、折叠等。外观沿用阅读时的样式
import { Decoration } from 'prosemirror-view'
import { NodeSelection } from 'prosemirror-state'
import { TableMap } from 'prosemirror-tables'
import { schema } from './editor-schema.js'

const n = schema.nodes

export function el(tag, attrs = {}, ...children) {
  const dom = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs)) {
    if (name.startsWith('on')) dom.addEventListener(name.slice(2), value)
    else if (value === true) dom.setAttribute(name, '')
    else if (value !== false && value !== null && value !== undefined) dom.setAttribute(name, value)
  }
  dom.append(...children.filter((c) => c !== null && c !== undefined && c !== false))
  return dom
}
const parse = (html) => {
  const box = document.createElement('template')
  box.innerHTML = html
  return box.content
}

/** 只有正文部分的变化才交给编辑器处理 */
const outside = (contentDOM) => (mutation) => mutation.type !== 'selection' && !contentDOM.contains(mutation.target)
const setAttrs = (view, getPos, attrs) => {
  const pos = getPos()
  const node = view.state.doc.nodeAt(pos)
  const { tr, selection } = view.state
  tr.setNodeMarkup(pos, null, { ...node.attrs, ...attrs })
  if (selection instanceof NodeSelection && selection.from === pos) tr.setSelection(NodeSelection.create(tr.doc, pos))
  view.dispatch(tr)
}
const readonly = { contenteditable: 'false' }

let katex
/** 公式在浏览器里排版，改的时候马上能看到结果 */
export async function drawFormula(dom, tex, displayMode) {
  if (!katex) {
    if (!document.querySelector('link[href="/static/katex/katex.min.css"]')) document.head.append(el('link', { rel: 'stylesheet', href: '/static/katex/katex.min.css' }))
    katex = import('katex')
  }
  const { default: lib } = await katex
  lib.render(tex, dom, { displayMode, throwOnError: false, strict: false, trust: false })
}

let mermaid
export async function drawDiagrams(root) {
  if (!root.querySelector('pre.mermaid:not([data-processed])')) return
  mermaid ??= window.mermaid ? Promise.resolve() : new Promise((done) => document.head.append(el('script', { src: '/static/mermaid.min.js', onload: done })))
  await mermaid
  // 没有放进页面的图量不出文字宽度
  if (root.isConnected) await window.drawDiagrams(root)
}

/** tools 由 editor-doc.js 提供：meta、languages、upload、fragment、ui */
export function nodeViews(tools) {
  return {
    title(node) {
      const contentDOM = el('h1')
      const meta = el('p', { class: 'article-meta', ...readonly })
      meta.innerHTML = tools.meta
      tools.metaDOM = meta
      return { dom: el('header', { class: 'article-header' }, contentDOM, meta), contentDOM, stopEvent: (e) => meta.contains(e.target), ignoreMutation: outside(contentDOM), update: (next) => next.type === node.type }
    },

    todo_item(node, view, getPos) {
      const box = el('input', { type: 'checkbox', ...readonly })
      const contentDOM = el('div')
      const dom = el('li', {}, box, contentDOM)
      const show = ({ done }) => {
        dom.classList.toggle('is-done', done)
        box.checked = done
        box.setAttribute('aria-label', done ? '已完成' : '未完成')
      }
      show(node.attrs)
      box.addEventListener('change', () => setAttrs(view, getPos, { done: box.checked }))
      return {
        dom, contentDOM, stopEvent: (e) => e.target === box, ignoreMutation: outside(contentDOM),
        update(next) {
          if (next.type !== node.type) return false
          show(next.attrs)
          return true
        },
      }
    },

    callout(node, view, getPos) {
      const emoji = el('button', { type: 'button', class: 'callout-emoji', title: '换表情和颜色', ...readonly })
      const contentDOM = el('div', { class: 'callout-body' })
      const dom = el('div', {}, emoji, contentDOM)
      const show = (attrs) => {
        // 编辑器会给选中的块加类名，只换自己的
        dom.classList.remove(...[...dom.classList].filter((c) => /^(callout|bg-|bd-|fc-)/.test(c)))
        dom.classList.add('callout', ...[attrs.bg && `bg-${attrs.bg}`, attrs.border && `bd-${attrs.border}`, attrs.color && `fc-${attrs.color}`].filter(Boolean))
        emoji.textContent = attrs.emoji
      }
      show(node.attrs)
      emoji.addEventListener('mousedown', (e) => e.preventDefault())
      emoji.addEventListener('click', () => tools.ui.calloutPanel(emoji, view.state.doc.nodeAt(getPos()).attrs, (attrs) => setAttrs(view, getPos, attrs)))
      return {
        dom, contentDOM, stopEvent: (e) => emoji.contains(e.target), ignoreMutation: outside(contentDOM),
        update(next) {
          if (next.type !== node.type) return false
          show(next.attrs)
          return true
        },
      }
    },

    /** 展开和收起只影响眼前，不算修改；默认是否收起在块菜单里改 */
    details(node) {
      const toggle = el('button', { type: 'button', class: 'ed-fold-mark', 'aria-label': '展开或收起', ...readonly })
      const contentDOM = el('div', { class: 'ed-fold-body' })
      const dom = el('div', { class: 'ed-fold' }, toggle, contentDOM)
      dom.classList.toggle('is-open', node.attrs.open || tools.ready)
      toggle.addEventListener('mousedown', (e) => e.preventDefault())
      toggle.addEventListener('click', () => dom.classList.toggle('is-open'))
      return { dom, contentDOM, stopEvent: (e) => e.target === toggle, ignoreMutation: outside(contentDOM), update: (next) => next.type === node.type }
    },

    code_block(node, view, getPos) {
      const pick = el('select', { 'aria-label': '代码语言' }, ...tools.languages.map((name) => el('option', { value: name }, name)))
      const wrap = el('button', { type: 'button' }, '自动换行')
      const contentDOM = el('code', { spellcheck: 'false' })
      const pre = el('pre', {}, contentDOM)
      const dom = el('figure', { class: 'code' }, el('figcaption', readonly, pick, el('span', {}, wrap, el('button', { type: 'button', 'data-copy': true }, '复制'))), pre)
      const show = (attrs) => {
        pick.value = attrs.lang
        pre.classList.toggle('is-wrap', attrs.wrap)
        wrap.setAttribute('aria-pressed', String(attrs.wrap))
      }
      show(node.attrs)
      pick.addEventListener('change', () => {
        setAttrs(view, getPos, { lang: pick.value })
        view.focus()
      })
      wrap.addEventListener('click', () => setAttrs(view, getPos, { wrap: !pre.classList.contains('is-wrap') }))
      return {
        dom, contentDOM, stopEvent: (e) => e.target.closest?.('figcaption') !== null && dom.contains(e.target) && !contentDOM.contains(e.target), ignoreMutation: outside(contentDOM),
        update(next) {
          if (next.type !== node.type) return false
          show(next.attrs)
          return true
        },
      }
    },

    table: (node, view, getPos) => new TableView(node, view, getPos),
    image: (node, view, getPos) => imageView(node, view, getPos, tools),
    embed: (node, view, getPos) => embedView(node, view, getPos, tools),

    equation(node, view, getPos, decorations) {
      const dom = el('span', { class: 'ed-equation', ...readonly })
      const draw = (next, deco) => drawFormula(dom, next.attrs.tex || '\\square', deco.some((d) => d.spec.display))
      draw(node, decorations)
      dom.addEventListener('click', () => {
        const pos = getPos()
        tools.ui.formulaPanel(dom, view.state.doc.nodeAt(pos).attrs.tex, (tex) => {
          if (tex) setAttrs(view, getPos, { tex })
          else view.dispatch(view.state.tr.delete(getPos(), getPos() + 1))
          view.focus()
        })
      })
      if (!node.attrs.tex) setTimeout(() => dom.isConnected && dom.click())
      return {
        dom, ignoreMutation: () => true,
        update(next, deco) {
          if (next.type !== node.type) return false
          draw(next, deco)
          return true
        },
      }
    },

    chip(node, view, getPos) {
      const dom = el('span', { class: 'ed-chip', ...readonly })
      const show = (next) => {
        dom.replaceChildren(parse(next.attrs.view))
        dom.firstElementChild?.removeAttribute('href')
      }
      show(node)
      dom.addEventListener('click', () => {
        const { source } = view.state.doc.nodeAt(getPos()).attrs
        const time = parse(source).querySelector('time')
        if (!time) return
        tools.ui.datePanel(dom, time.getAttribute('datetime') ?? '', async (datetime) => {
          const [paragraph] = await tools.fragment(`<p><time datetime="${datetime}"></time></p>`)
          setAttrs(view, getPos, paragraph.content[0].attrs)
        })
      })
      return {
        dom, ignoreMutation: () => true,
        update(next) {
          if (next.type !== node.type) return false
          if (next.attrs.view !== node.attrs.view) show(next)
          node = next
          return true
        },
      }
    },
  }
}

// ───────────────────────── 图片和嵌入的内容 ─────────────────────────

function imageView(node, view, getPos, tools) {
  const box = el('div', { class: 'ed-image' })
  const caption = el('figcaption', { contenteditable: 'plaintext-only', 'data-placeholder': '添加图片说明', spellcheck: 'false' })
  const dom = el('figure', { class: 'image', ...readonly }, box, caption)
  let shown

  function draw({ attrs }) {
    dom.classList.toggle('ta-center', attrs.align === 2)
    dom.classList.toggle('ta-right', attrs.align === 3)
    dom.classList.toggle('has-caption', Boolean(attrs.caption))
    if (document.activeElement !== caption && caption.textContent !== attrs.caption) caption.textContent = attrs.caption
    const content = attrs.view || attrs.src
    if (shown !== content) {
      shown = content
      const parts = attrs.view ? [...parse(attrs.view).querySelectorAll('img, .placeholder')] : [el('img', { src: attrs.src, alt: '', referrerpolicy: 'no-referrer' })]
      for (const part of parts) {
        part.removeAttribute('data-zoom')
        part.draggable = false
      }
      const [first] = parts
      if (first?.matches('.placeholder')) {
        first.append(el('button', { type: 'button', class: 'ed-upload', onclick: () => tools.fill(view, getPos) }, '上传图片'))
        box.replaceChildren(first)
      } else box.replaceChildren(...parts, ...['left', 'right'].map((side) => el('i', { class: `ed-resize is-${side}`, onpointerdown: (e) => resize(e, side) })))
    }
    for (const img of box.querySelectorAll('img')) if (attrs.width) img.style.width = `${attrs.width}px`
  }

  function resize(e, side) {
    e.preventDefault()
    const images = [...box.querySelectorAll('img')]
    const start = images.find((img) => img.offsetWidth).offsetWidth
    const max = dom.clientWidth
    // 居中的图片两边一起变
    const speed = (view.state.doc.nodeAt(getPos()).attrs.align === 2 ? 2 : 1) * (side === 'left' ? -1 : 1)
    let width = start
    const move = (m) => {
      width = Math.round(Math.min(max, Math.max(60, start + (m.clientX - e.clientX) * speed)))
      for (const img of images) img.style.width = `${width}px`
    }
    e.target.setPointerCapture(e.pointerId)
    e.target.addEventListener('pointermove', move)
    e.target.addEventListener('lostpointercapture', () => {
      e.target.removeEventListener('pointermove', move)
      if (width !== start) setAttrs(view, getPos, { width })
    }, { once: true })
  }

  caption.addEventListener('input', () => setAttrs(view, getPos, { caption: caption.textContent.replace(/\s+/g, ' ') }))
  caption.addEventListener('keydown', (e) => {
    if ((e.key !== 'Enter' && e.key !== 'Escape') || e.isComposing) return
    e.preventDefault()
    view.focus()
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, getPos())))
  })
  draw(node)
  return {
    dom, ignoreMutation: () => true,
    stopEvent: (e) => caption.contains(e.target) || Boolean(e.target.closest?.('.ed-resize, .ed-upload')),
    update(next) {
      if (next.type !== node.type) return false
      draw(next)
      return true
    },
  }
}

export const kindOf = (source) => parse(source).firstElementChild?.localName ?? ''
export const codeOf = (source) => parse(source).textContent

function embedView(node, view, getPos, tools) {
  const content = el('div')
  const dom = el('div', { class: 'ed-embed', ...readonly }, content)
  let shown
  function draw({ attrs }) {
    if (shown === attrs.view) return
    shown = attrs.view
    content.replaceChildren(parse(attrs.view))
    for (const zoom of content.querySelectorAll('[data-zoom]')) zoom.removeAttribute('data-zoom')
    for (const link of content.querySelectorAll('a')) link.removeAttribute('href')
    // 内嵌网页会吃掉点击，盖一层才能选中
    if (content.querySelector('iframe, video, audio')) content.append(el('div', { class: 'ed-shield' }))
    const empty = content.querySelector('.placeholder')
    if (empty) empty.append(el('button', { type: 'button', class: 'ed-upload', onclick: () => tools.fill(view, getPos) }, '上传附件'))
    requestAnimationFrame(() => drawDiagrams(content))
  }
  draw(node)
  dom.addEventListener('dblclick', () => tools.ui.editEmbed(view, getPos()))
  return {
    dom, ignoreMutation: () => true, stopEvent: (e) => Boolean(e.target.closest?.('.ed-upload, [data-copy]')),
    update(next) {
      if (next.type !== node.type) return false
      draw(next)
      return true
    },
  }
}

// ───────────────────────── 表格 ─────────────────────────

const FIT = 920
const FULL = 780
const DEFAULT = 120

/** 每一列的宽度，从覆盖它的单元格里取 */
function widthsOf(node) {
  const map = TableMap.get(node)
  return Array.from({ length: map.width }, (_, c) => {
    for (let r = 0; r < map.height; r++) {
      const pos = map.map[r * map.width + c]
      const width = node.nodeAt(pos).attrs.colwidth?.[c - map.colCount(pos)]
      if (width) return width
    }
    return DEFAULT
  })
}

/** 列宽按比例显示，和阅读时一样；拖动列的右边可以改宽度 */
class TableView {
  constructor(node, view, getPos) {
    this.node = node
    this.view = view
    this.getPos = getPos
    this.contentDOM = el('tbody')
    this.cols = el('colgroup')
    this.table = el('table', {}, this.cols, this.contentDOM)
    this.handle = el('i', { class: 'ed-column', ...readonly })
    this.scroll = el('div', { class: 'table-scroll' }, this.table, this.handle)
    this.data = Boolean(node.attrs.kind)
    this.dom = this.data ? el('figure', { class: 'data-table' }, this.scroll) : this.scroll
    if (!this.data) {
      this.scroll.addEventListener('mousemove', (e) => this.hover(e))
      this.scroll.addEventListener('mouseleave', () => this.dragging || (this.handle.hidden = true))
      this.handle.addEventListener('pointerdown', (e) => this.drag(e))
    }
    this.handle.hidden = true
    this.draw()
  }

  draw(widths = widthsOf(this.node)) {
    if (this.data) return
    const total = widths.reduce((a, w) => a + w, 0)
    this.table.className = ['doc-table', total <= FIT && 'is-fit', total >= FULL && total <= FIT && 'is-full'].filter(Boolean).join(' ')
    this.table.style.width = `${total}px`
    this.cols.replaceChildren(...widths.map((w) => el('col', { style: `width:${((w / total) * 100).toFixed(2)}%` })))
  }

  /** 鼠标靠近一列的右边时显示拖动条 */
  hover(e) {
    if (this.dragging) return
    const box = this.table.getBoundingClientRect()
    let edge = box.left
    this.column = -1
    const widths = widthsOf(this.node)
    const scale = box.width / widths.reduce((a, w) => a + w, 0)
    widths.forEach((w, c) => {
      edge += w * scale
      if (Math.abs(e.clientX - edge) < 6) {
        this.column = c
        this.handle.style.left = `${edge - this.scroll.getBoundingClientRect().left + this.scroll.scrollLeft}px`
      }
    })
    this.handle.hidden = this.column < 0
    this.handle.style.height = `${box.height}px`
  }

  drag(e) {
    e.preventDefault()
    const start = widthsOf(this.node)
    const { column } = this
    const scale = this.table.getBoundingClientRect().width / start.reduce((a, w) => a + w, 0)
    const left = Number.parseFloat(this.handle.style.left)
    const widths = [...start]
    this.dragging = true
    this.handle.setPointerCapture(e.pointerId)
    const move = (m) => {
      widths[column] = Math.max(50, Math.round(start[column] + (m.clientX - e.clientX) / scale))
      this.draw(widths)
      this.handle.style.left = `${left + (widths[column] - start[column]) * scale}px`
    }
    this.handle.addEventListener('pointermove', move)
    this.handle.addEventListener('lostpointercapture', () => {
      this.handle.removeEventListener('pointermove', move)
      this.dragging = false
      this.handle.hidden = true
      if (widths[column] !== start[column]) this.save(widths)
    }, { once: true })
  }

  save(widths) {
    const { tr } = this.view.state
    const map = TableMap.get(this.node)
    const start = this.getPos() + 1
    for (const pos of new Set(map.map)) {
      const cell = this.node.nodeAt(pos)
      const from = map.colCount(pos)
      tr.setNodeAttribute(start + pos, 'colwidth', widths.slice(from, from + cell.attrs.colspan))
    }
    this.view.dispatch(tr)
  }

  update(node) {
    if (node.type !== this.node.type || node.attrs.kind !== this.node.attrs.kind) return false
    this.node = node
    this.draw()
    return true
  }

  ignoreMutation(mutation) {
    return outside(this.contentDOM)(mutation)
  }

  stopEvent(e) {
    return e.target === this.handle
  }
}

// ───────────────────────── 随内容变化的显示 ─────────────────────────

/** 空的地方显示提示；单独成段的公式居中 */
export function hints(state, focused) {
  const out = []
  const { $from, empty } = state.selection
  const [title, first] = [state.doc.firstChild, state.doc.childCount > 1 && state.doc.child(1)]
  if (!title.content.size) out.push(Decoration.node(0, title.nodeSize, { class: 'is-empty' }))
  const blank = state.doc.childCount === 2 && first.type === n.paragraph && !first.content.size
  state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    if (node.childCount === 1 && node.firstChild.type === n.equation && node.type === n.paragraph) out.push(Decoration.node(pos + 1, pos + 2, {}, { display: true }))
    if (node.content.size || node.type === n.title) return false
    const here = focused && empty && $from.parent === node && $from.before() === pos
    const hint = node.type === n.heading ? `标题 ${node.attrs.level}` : node.type === n.summary ? '折叠的标题' : node.type === n.paragraph && (here || blank) && !state.doc.resolve(pos).node(-1)?.attrs?.kind ? '输入 “/” 插入内容' : ''
    if (hint) out.push(Decoration.node(pos, pos + node.nodeSize, { class: 'is-empty', 'data-placeholder': hint }))
    return false
  })
  return out
}

/** 服务端给代码着色后的 HTML 换成一段段的样式 */
export function paintCode(html, from) {
  const out = []
  let at = from
  const walk = (node) => {
    if (node.nodeType === 3) {
      at += node.length
      return
    }
    const start = at
    node.childNodes.forEach(walk)
    if (node.className) out.push(Decoration.inline(start, at, { class: node.className }))
  }
  parse(html).childNodes.forEach(walk)
  return out
}
