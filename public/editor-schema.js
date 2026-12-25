// 编辑器里能放的内容。和 src/format/editable.ts 对应，两边要一起改。
// toDOM 用的类名和阅读时一样（见 src/format/render.ts），所以切换到编辑时版面不变
import { Schema } from 'prosemirror-model'
import { tableNodes } from 'prosemirror-tables'

const ALIGNS = ['', '', 'ta-center', 'ta-right']
const classes = (...names) => names.filter(Boolean).join(' ') || null
const lookClasses = ({ align, bg }) => [ALIGNS[align], bg > 0 && `block-bg bg-${bg}`]

/** 从别处粘贴进来的对齐方式 */
const alignOf = (dom) => Math.max(0, ['', 'left', 'center', 'right'].indexOf(dom.style?.textAlign || dom.getAttribute('align') || ''))
const look = { align: { default: 0 }, bg: { default: 0 } }

/** 复制出去时把完整的属性写在 data-ed 里，粘贴回来就不会丢 */
const keep = (node) => ({ 'data-ed': node.type.name, 'data-attrs': JSON.stringify(node.attrs) })
const restore = (name, rest = {}) => ({
  tag: `[data-ed="${name}"]`, priority: 70, ...rest,
  getAttrs: (dom) => {
    try {
      const given = JSON.parse(dom.dataset.attrs)
      // 剪贴板的内容可能来自别的网站，类型要对得上，显示用的网页要去掉脚本
      return Object.fromEntries(Object.entries(nodes[name].attrs).filter(([key]) => key in given).map(([key, spec]) => {
        const value = { number: Number, boolean: Boolean }[typeof spec.default]?.(given[key]) ?? String(given[key])
        return [key, key === 'view' ? cleanView(value) : Number.isNaN(value) ? spec.default : value]
      }))
    } catch {
      return false
    }
  },
})
function cleanView(html) {
  const { body } = new DOMParser().parseFromString(html, 'text/html')
  for (const el of body.querySelectorAll('*')) {
    if (el.matches('script, style, link, meta, base, form, object, embed, template')) el.remove()
    else for (const { name, value } of [...el.attributes]) if (/^on|^srcdoc$/i.test(name) || /^\s*(javascript|vbscript):/i.test(value)) el.removeAttribute(name)
  }
  return body.innerHTML
}

const tables = tableNodes({
  tableGroup: 'block', cellContent: 'block+',
  cellAttributes: {
    align: { default: '', getFromDOM: (dom) => dom.getAttribute('align') ?? '', setDOMAttr: (value, attrs) => value && (attrs.class = { center: 'ta-center', right: 'num' }[value] ?? '') },
    field: { default: '' },
    currency: { default: '' },
  },
})

const nodes = {
  doc: { content: 'title block+' },
  title: { content: 'text*', marks: '', defining: true, isolating: true, toDOM: () => ['h1', 0] },
  paragraph: {
    content: 'inline*', group: 'block',
    attrs: { ...look, indent: { default: false } },
    parseDOM: [{ tag: 'p', getAttrs: (dom) => ({ align: alignOf(dom) }) }],
    toDOM: (node) => ['p', { class: classes(...lookClasses(node.attrs), node.attrs.indent && 'indent') }, 0],
  },
  heading: {
    content: 'inline*', group: 'block', defining: true,
    attrs: { ...look, level: { default: 1 }, id: { default: '' }, seq: { default: '' } },
    parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({ tag: `h${level}`, getAttrs: (dom) => ({ level, align: alignOf(dom) }) })),
    toDOM(node) {
      const { level } = node.attrs
      const attrs = { class: classes('hd', `hd-${level}`, ...lookClasses(node.attrs)) }
      return level > 6 ? ['div', { ...attrs, role: 'heading', 'aria-level': level }, 0] : [`h${level}`, attrs, 0]
    },
  },
  bullet_list: { content: 'list_item+', group: 'block list', parseDOM: [{ tag: 'ul' }], toDOM: () => ['ul', 0] },
  ordered_list: {
    content: 'list_item+', group: 'block list',
    attrs: { start: { default: 1 } },
    parseDOM: [{ tag: 'ol', getAttrs: (dom) => ({ start: dom.hasAttribute('start') ? Number(dom.getAttribute('start')) || 1 : 1 }) }],
    toDOM: (node) => ['ol', node.attrs.start === 1 ? {} : { start: node.attrs.start }, 0],
  },
  todo_list: { content: 'todo_item+', group: 'block list', parseDOM: [{ tag: 'ul.todos', priority: 60 }], toDOM: () => ['ul', { class: 'todos' }, 0] },
  list_item: { content: 'paragraph block*', defining: true, parseDOM: [{ tag: 'li' }], toDOM: () => ['li', 0] },
  todo_item: {
    content: 'paragraph block*', defining: true,
    attrs: { done: { default: false } },
    parseDOM: [{ tag: '.todos > li', priority: 60, getAttrs: (dom) => ({ done: dom.classList.contains('is-done') }) }],
    toDOM: (node) => ['li', { class: classes(node.attrs.done && 'is-done') }, 0],
  },
  blockquote: { content: 'block+', group: 'block', defining: true, parseDOM: [{ tag: 'blockquote' }], toDOM: () => ['blockquote', 0] },
  callout: {
    content: 'block+', group: 'block', defining: true,
    attrs: { emoji: { default: '💡' }, bg: { default: 5 }, border: { default: 5 }, color: { default: 0 } },
    parseDOM: [restore('callout')],
    toDOM: (node) => ['div', keep(node), 0],
  },
  details: {
    content: 'summary nest', group: 'block', defining: true, isolating: true,
    attrs: { open: { default: true } },
    parseDOM: [restore('details')],
    toDOM: (node) => ['div', keep(node), 0],
  },
  summary: {
    content: 'inline*', defining: true,
    attrs: { ...look, level: { default: 0 }, id: { default: '' }, seq: { default: '' } },
    parseDOM: [restore('summary')],
    toDOM: (node) => ['div', { ...keep(node), class: classes('ed-summary', node.attrs.level && `hd hd-${node.attrs.level}`, ...lookClasses(node.attrs)) }, 0],
  },
  nest: { content: 'block+', defining: true, parseDOM: [{ tag: 'div.nest' }], toDOM: () => ['div', { class: 'nest' }, 0] },
  code_block: {
    content: 'text*', marks: '', group: 'block', code: true, defining: true,
    attrs: { lang: { default: '纯文本' }, wrap: { default: false } },
    parseDOM: [restore('code_block', { preserveWhitespace: 'full' }), { tag: 'pre', preserveWhitespace: 'full' }],
    toDOM: (node) => ['pre', keep(node), ['code', 0]],
  },
  divider: { group: 'block', parseDOM: [{ tag: 'hr' }], toDOM: () => ['hr'] },
  grid: { content: 'column+', group: 'block', isolating: true, parseDOM: [{ tag: 'div.grid' }], toDOM: () => ['div', { class: 'grid' }, 0] },
  column: {
    content: 'block+', isolating: true,
    attrs: { ratio: { default: 50 } },
    parseDOM: [restore('column')],
    toDOM: (node) => ['div', { ...keep(node), class: 'grid-col', style: `flex-grow:${node.attrs.ratio}` }, 0],
  },
  ...tables,
  table: { ...tables.table, attrs: { kind: { default: '' } }, parseDOM: [{ tag: 'table', getAttrs: (dom) => ({ kind: dom.dataset.kind ?? '' }) }], toDOM: (node) => ['table', { 'data-kind': node.attrs.kind }, ['tbody', 0]] },
  image: {
    group: 'block', atom: true, draggable: true,
    // view 是服务端给出的显示内容；align 1 左、2 中、3 右
    attrs: { src: { default: '' }, svg: { default: '' }, width: { default: 0 }, align: { default: 2 }, caption: { default: '' }, view: { default: '' } },
    parseDOM: [restore('image'), { tag: 'img[src]', getAttrs: (dom) => (/^(https?:|data:image\/)/i.test(dom.getAttribute('src')) ? { src: dom.getAttribute('src'), caption: '' } : false) }],
    toDOM: (node) => ['img', { ...keep(node), src: viewSource(node.attrs.view) ?? node.attrs.src, alt: node.attrs.caption }],
  },
  embed: {
    group: 'block', atom: true, draggable: true,
    attrs: { source: {}, view: { default: '' } },
    parseDOM: [restore('embed')],
    toDOM: (node) => ['div', keep(node)],
  },
  text: { group: 'inline' },
  hard_break: { inline: true, group: 'inline', selectable: false, parseDOM: [{ tag: 'br' }], toDOM: () => ['br'] },
  equation: {
    inline: true, group: 'inline', atom: true,
    attrs: { tex: { default: '' } },
    parseDOM: [restore('equation')],
    toDOM: (node) => ['span', keep(node), node.attrs.tex],
  },
  chip: {
    inline: true, group: 'inline', atom: true,
    attrs: { source: {}, view: { default: '' } },
    parseDOM: [restore('chip')],
    toDOM: (node) => ['span', keep(node), new DOMParser().parseFromString(node.attrs.view, 'text/html').body.textContent],
  },
}

const viewSource = (view) => view && new DOMParser().parseFromString(view, 'text/html').querySelector('img')?.src

const simple = (tag, ...parse) => ({ parseDOM: [{ tag }, ...parse], toDOM: () => [tag, 0] })
const tinted = (prefix) => ({
  attrs: { c: {} },
  parseDOM: [{ tag: `span[class*="${prefix}-"]`, consuming: false, getAttrs: (dom) => ({ c: Number(dom.className.match(new RegExp(`\\b${prefix}-(\\d+)`))?.[1]) || 1 }) }],
  toDOM: (mark) => ['span', { class: `${prefix}-${mark.attrs.c}` }, 0],
})

const marks = {
  link: {
    attrs: { href: {} }, inclusive: false,
    parseDOM: [{ tag: 'a[href]', getAttrs: (dom) => (/^(https?:|mailto:|tel:|lark:|feishu:|#)/i.test(dom.getAttribute('href')) ? { href: dom.getAttribute('href') } : false) }],
    toDOM: (mark) => ['a', { href: mark.attrs.href, rel: 'noopener noreferrer' }, 0],
  },
  // 数字的来源，保存时写回 source 属性。编辑时用虚线标出，鼠标移上去能看到
  source: {
    attrs: { note: {} }, inclusive: false,
    parseDOM: [{ tag: 'span[data-source]', getAttrs: (dom) => ({ note: dom.dataset.source }) }],
    toDOM: (mark) => ['span', { class: 'ed-source', 'data-source': mark.attrs.note, title: `来源：${mark.attrs.note}` }, 0],
  },
  color: tinted('fc'),
  highlight: tinted('bg'),
  strong: simple('strong', { tag: 'b', getAttrs: (dom) => dom.style.fontWeight !== 'normal' && null }, { style: 'font-weight', getAttrs: (value) => /^(bold(er)?|[6-9]\d{2})$/.test(value) && null }),
  em: simple('em', { tag: 'i' }, { style: 'font-style=italic' }),
  underline: simple('u', { style: 'text-decoration', consuming: false, getAttrs: (value) => value.includes('underline') && null }),
  strike: simple('s', { tag: 'del' }, { tag: 'strike' }, { style: 'text-decoration', consuming: false, getAttrs: (value) => value.includes('line-through') && null }),
  code: { ...simple('code'), code: true },
}

export const schema = new Schema({ nodes, marks })
