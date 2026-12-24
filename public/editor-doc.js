// 飞书文档的编辑器：直接在正文的位置上改。内容的定义在 editor-schema.js，由 src/format/editable.ts 和 HTML 互相转换
import { dropCursor } from 'prosemirror-dropcursor'
import { gapCursor } from 'prosemirror-gapcursor'
import { history } from 'prosemirror-history'
import { keymap } from 'prosemirror-keymap'
import { Node } from 'prosemirror-model'
import { EditorState, Plugin, PluginKey, TextSelection } from 'prosemirror-state'
import { tableEditing } from 'prosemirror-tables'
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view'
import { insertBlock, KEYS, RULES } from './editor-commands.js'
import { schema } from './editor-schema.js'
import { closeUi, editLink, normalUrl, panels, uiPlugins } from './editor-ui.js'
import { hints, kindOf, nodeViews, paintCode } from './editor-views.js'

const n = schema.nodes

export async function openDocument({ id, mount, data, meta, saver, onTitle, onPage }) {
  const tools = {
    meta, languages: data.languages, ready: false, metaDOM: null,
    say: (message) => toast(message),
    fragment: async (html) => (await api('POST', `/documents/${id}/fragment`, { html })).content,
    upload, fill, replace,
  }
  tools.ui = panels(tools)

  const doc = Node.fromJSON(schema, data.content)
  const codes = codeColors(doc, data.highlights)
  const anchors = headingIds()
  const uploads = uploadMarks()
  const state = EditorState.create({
    doc,
    plugins: [
      RULES, ...uiPlugins(tools),
      keymap({ 'Mod-k': editLink }), keymap(KEYS),
      history(), dropCursor({ color: 'var(--accent)', width: 2 }), gapCursor(),
      codes, anchors, uploads, hintPlugin(), revealFolds(), tail(), pasting(), tableEditing(),
    ],
  })
  const view = new EditorView({ mount }, {
    state,
    nodeViews: nodeViews(tools),
    attributes: { class: 'ed', spellcheck: 'false', role: 'textbox', 'aria-multiline': 'true', 'aria-label': '正文' },
    // 顶部栏会挡住正文，滚动时多留一些
    scrollMargin: { top: 80, bottom: 60, left: 0, right: 0 }, scrollThreshold: { top: 80, bottom: 60, left: 0, right: 0 },
    dispatchTransaction(tr) {
      view.updateState(view.state.apply(tr))
      if (!tr.docChanged) return
      onTitle(view.state.doc.firstChild.textContent)
      saver.change()
    },
  })
  tools.ready = true
  // 弹窗关闭后浏览器只还回焦点，不还回光标，需要自己放回去
  document.addEventListener('close', () => document.activeElement === view.dom && view.focus(), { capture: true, signal: saver.signal })
  view.dispatch(anchors.locate(view.state, data.toc))
  let problems = showProblems(view, data.problems)

  // ───────────────────────── 图片和附件 ─────────────────────────

  /** 每次上传都用新的名字，不会盖掉同名的旧文件，撤销后旧图还在 */
  const known = new Set()
  view.state.doc.descendants((node) => void (node.attrs.src && known.add(node.attrs.src)))
  async function store(file) {
    const [, stem, ext] = (file.name || '图片.png').match(/^(.*?)(\.\w+)?$/)
    const ref = `./files/${(stem || '文件').replace(/[\\/:*?"<>|#%\s]+/g, '-').slice(0, 60)}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}${ext || `.${file.type.split('/')[1]?.replace('svg+xml', 'svg') || 'bin'}`}`
    await api('PUT', `/documents/${id}/files?ref=${encodeURIComponent(ref)}`, file)
    known.add(ref)
    return ref
  }
  const attr = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  const htmlOf = (ref, file, asFile) =>
    !asFile && file.type.startsWith('image/') ? `<img src="${attr(ref)}">` : `<file src="${attr(ref)}" name="${attr(file.name || '附件')}"${/^(video|audio)\//.test(file.type) ? ' view="preview"' : ''}></file>`
  const fail = (err) => toast([err.message, err.hint].filter(Boolean).join('。'), 6000)

  async function upload(_view, files, at, asFile = false) {
    for (const file of files) {
      const mark = {}
      view.dispatch(view.state.tr.setMeta(uploads.marks, { add: mark, at: at ?? view.state.selection.from, name: file.name || '图片' }))
      try {
        const nodes = await tools.fragment(htmlOf(await store(file), file, asFile))
        const pos = uploads.find(view.state, mark)
        // 上传时所在的段落被删掉了，就不放了
        if (pos !== undefined) insertBlock(view, nodes.map((json) => schema.nodeFromJSON(json)), pos)
      } catch (err) {
        fail(err)
      } finally {
        if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(uploads.marks, { remove: mark }))
      }
    }
  }
  /** 换成另一张图，宽度和说明保持不变 */
  async function replace(_view, pos, file) {
    const old = view.state.doc.nodeAt(pos)
    try {
      const [json] = await tools.fragment(`<img src="${attr(await store(file))}">`)
      const now = findNode(old)
      if (now !== undefined) view.dispatch(view.state.tr.setNodeMarkup(now, null, { ...old.attrs, src: json.attrs.src, svg: '', view: json.attrs.view }))
    } catch (err) {
      fail(err)
    }
  }
  /** 补上还没有上传的文件，地址不变 */
  function fill(_view, getPos) {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: view.state.doc.nodeAt(getPos()).type === n.image ? 'image/*' : '' })
    input.addEventListener('change', async () => {
      const node = view.state.doc.nodeAt(getPos())
      const isImage = node.type === n.image
      const ref = isImage ? node.attrs.src : new DOMParser().parseFromString(node.attrs.source, 'text/html').querySelector('[src]').getAttribute('src')
      try {
        await api('PUT', `/documents/${id}/files?ref=${encodeURIComponent(ref)}`, input.files[0])
        const [json] = await tools.fragment(isImage ? `<img src="${attr(ref)}">` : node.attrs.source)
        view.dispatch(view.state.tr.setNodeMarkup(getPos(), null, { ...node.attrs, view: json.attrs.view }))
      } catch (err) {
        fail(err)
      }
    })
    input.click()
  }
  function findNode(node) {
    let found
    view.state.doc.descendants((other, pos) => {
      if (other === node) found = pos
      return found === undefined
    })
    return found
  }

  /** 粘贴进来的图片：直接写在网页里的，或者来自另一篇文档的，都存成这篇文档自己的文件 */
  async function adopt() {
    const found = []
    view.state.doc.descendants((node) => {
      const src = node.type === n.image ? node.attrs.src : node.type === n.embed && kindOf(node.attrs.source) === 'file' ? new DOMParser().parseFromString(node.attrs.source, 'text/html').querySelector('file').getAttribute('src') : ''
      if (!src || known.has(src) || /^https?:/i.test(src)) return
      const url = src.startsWith('data:') ? src : node.attrs.view.match(/(?:src|href)="(\/d\/\w+\/assets\/[\w-]+\.\w+)"/)?.[1]
      if (url) found.push({ node, src, url })
    })
    for (const { node, src, url } of found) {
      try {
        const [meta, body] = src.startsWith('data:') ? [src.slice(5, src.indexOf(';')), src.slice(src.indexOf(',') + 1)] : []
        const blob = meta ? new Blob([Uint8Array.from(atob(body), (c) => c.charCodeAt(0))], { type: meta }) : await (await fetch(url)).blob()
        const ref = await store(new File([blob], meta ? '' : decodeURIComponent(src.split('/').pop()), { type: blob.type }))
        const [json] = await tools.fragment(node.type === n.image ? `<img src="${attr(ref)}">` : node.attrs.source.replace(/src="[^"]*"/, `src="${attr(ref)}"`))
        const pos = findNode(node)
        if (pos !== undefined) view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, ...(node.type === n.image ? { src: ref, view: json.attrs.view } : json.attrs) }))
      } catch (err) {
        fail(err)
      }
    }
  }

  function pasting() {
    return new Plugin({
      props: {
        handlePaste(_view, event, slice) {
          const { clipboardData: clip } = event
          const text = clip.getData('text/plain').trim()
          const { selection } = view.state
          const { parent } = selection.$from
          if (parent.type.spec.code) return false
          const { doc } = view.state
          if (onPage(text, doc.childCount === 2 && !doc.textContent.trim() && doc.child(1).isTextblock)) return true
          if (parent.type === n.title) return false
          // 截图只有文件；从表格软件复制时文字和图片都有，用文字
          if (clip.files.length && !text) {
            upload(view, [...clip.files])
            return true
          }
          if (/^https?:\/\/\S+$/.test(text) && normalUrl(text)) {
            const mark = schema.marks.link.create({ href: text })
            const { from, to, empty } = selection
            view.dispatch(empty ? view.state.tr.replaceSelectionWith(schema.text(text, [mark]), false) : view.state.tr.addMark(from, to, mark))
            return true
          }
          let images = false
          slice.content.descendants((node) => void (images ||= node.type === n.image || node.type === n.embed))
          if (images) setTimeout(adopt)
          return false
        },
        handleDrop(_view, event) {
          const files = [...(event.dataTransfer?.files ?? [])]
          if (!files.length) return false
          event.preventDefault()
          upload(view, files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos)
          return true
        },
      },
    })
  }

  return {
    /** 显示用的内容不用提交 */
    collect() {
      const [, ...content] = JSON.parse(JSON.stringify(view.state.doc.toJSON().content, (key, value) => (key === 'view' ? undefined : value)))
      return { title: view.state.doc.firstChild.textContent, content }
    },
    update(result) {
      view.dispatch(anchors.locate(view.state, result.toc))
      problems = showProblems(view, result.problems, problems)
    },
    /** 标题下面的作者、协作者和修改时间。没变时不动，免得头像闪一下 */
    setMeta(html) {
      if (html === tools.meta) return
      tools.meta = html
      tools.metaDOM.innerHTML = html
    },
    focusTitle() {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)))
      view.focus()
    },
    destroy() {
      closeUi()
      problems?.remove()
      view.destroy()
    },
  }
}

// ───────────────────────── 显示 ─────────────────────────

function hintPlugin() {
  const key = new PluginKey('hints')
  return new Plugin({
    key,
    state: {
      init: () => false,
      apply: (tr, focused) => tr.getMeta(key) ?? focused,
    },
    props: {
      decorations: (state) => DecorationSet.create(state.doc, hints(state, key.getState(state))),
      handleDOMEvents: Object.fromEntries([['focus', true], ['blur', false]].map(([name, value]) => [name, (view) => {
        view.dispatch(view.state.tr.setMeta(key, value))
        return false
      }])),
    },
  })
}

/** 目录链接到的标题 id。没有写 id 的标题用自动编号，保存后由服务端给出 */
function headingIds() {
  const key = new PluginKey('anchors')
  const plugin = new Plugin({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set) {
        const ids = tr.getMeta(key)
        if (!ids) return set.map(tr.mapping, tr.doc)
        const out = []
        tr.doc.descendants((node, pos) => {
          if ((node.type === n.heading || (node.type === n.summary && node.attrs.level)) && node.textContent.trim()) {
            const id = ids[out.length]
            if (id) out.push(Decoration.node(pos, pos + node.nodeSize, { id }))
          }
          return !node.isTextblock
        })
        return DecorationSet.create(tr.doc, out)
      },
    },
    props: { decorations: (state) => key.getState(state) },
  })
  plugin.locate = (state, toc) => state.tr.setMeta(key, toc.map((t) => t.id)).setMeta('addToHistory', false)
  return plugin
}

/** 代码着色由服务端计算，和阅读时一样。输入时先沿用原来的颜色，停下来再更新 */
function codeColors(doc, highlights) {
  const key = new PluginKey('code')
  const colored = new WeakMap()
  const blocksOf = (root) => {
    const out = []
    root.descendants((node, pos) => {
      if (node.type === n.code_block) out.push({ node, pos })
      return !node.isTextblock
    })
    return out
  }
  return new Plugin({
    key,
    state: {
      init: () => DecorationSet.create(doc, blocksOf(doc).flatMap(({ node, pos }, i) => {
        colored.set(node, true)
        return paintCode(highlights[i] ?? '', pos + 1)
      })),
      apply(tr, set) {
        let next = tr.docChanged ? set.map(tr.mapping, tr.doc) : set
        const done = tr.getMeta(key)
        if (!done) return next
        for (const { node, pos } of blocksOf(tr.doc)) {
          if (node !== done.node) continue
          next = next.remove(next.find(pos, pos + node.nodeSize)).add(tr.doc, paintCode(done.html, pos + 1))
        }
        return next
      },
    },
    props: { decorations: (state) => key.getState(state) },
    view() {
      let timer
      return {
        update(view, old) {
          if (old.doc === view.state.doc) return
          clearTimeout(timer)
          timer = setTimeout(async () => {
            for (const { node } of blocksOf(view.state.doc)) {
              if (colored.has(node)) continue
              colored.set(node, true)
              const { html } = await api('POST', '/highlight', { text: node.textContent, language: node.attrs.lang }).catch(() => ({}))
              if (html !== undefined && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, { node, html }))
            }
          }, 250)
        },
        destroy: () => clearTimeout(timer),
      }
    },
  })
}

/** 上传时在原位置显示进度，位置跟着内容变 */
function uploadMarks() {
  const key = new PluginKey('uploads')
  const plugin = new Plugin({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set) {
        const next = set.map(tr.mapping, tr.doc)
        const { add, remove, at, name } = tr.getMeta(key) ?? {}
        if (add) return next.add(tr.doc, [Decoration.widget(at, () => Object.assign(document.createElement('span'), { className: 'ed-uploading', textContent: `正在上传 ${name}` }), { mark: add })])
        return remove ? next.remove(next.find(undefined, undefined, (spec) => spec.mark === remove)) : next
      },
    },
    props: { decorations: (state) => key.getState(state) },
  })
  plugin.marks = key
  plugin.find = (state, mark) => key.getState(state).find(undefined, undefined, (spec) => spec.mark === mark)[0]?.from
  return plugin
}

/** 光标进到收起的折叠里时，自动展开 */
const revealFolds = () => new Plugin({
  view: () => ({
    update(view) {
      const { $from } = view.state.selection
      for (let depth = $from.depth; depth > 0; depth--) {
        if ($from.node(depth).type === n.nest) view.nodeDOM($from.before(depth - 1))?.classList.add('is-open')
      }
    },
  }),
})

/** 点正文下面的空白，接着往下写 */
const tail = () => new Plugin({
  props: {
    handleDOMEvents: {
      mousedown(view, event) {
        const last = view.dom.lastElementChild
        if (event.target !== view.dom || event.clientY < last.getBoundingClientRect().bottom) return false
        event.preventDefault()
        const { tr, doc } = view.state
        if (doc.lastChild.type !== n.paragraph || doc.lastChild.content.size) tr.insert(doc.content.size, n.paragraph.create())
        view.dispatch(tr.setSelection(TextSelection.atEnd(tr.doc)).scrollIntoView())
        view.focus()
        return true
      },
    },
  },
})

/** 不符合飞书文档格式的地方列在正文上面，点一下到对应的位置 */
function showProblems(view, problems, old) {
  const errors = problems.filter((p) => p.level === 'error')
  old?.remove()
  if (!errors.length) return undefined
  const box = Object.assign(document.createElement('div'), { className: 'alert ed-problems' })
  box.append(Object.assign(document.createElement('b'), { textContent: `有 ${errors.length} 处内容不符合飞书文档格式，转换前需要修改` }))
  for (const { message, hint, at } of errors) {
    const row = document.createElement('p')
    row.append(message + (hint ? `。${hint}` : ''))
    if (at.length) {
      row.append(Object.assign(document.createElement('button'), {
        type: 'button', textContent: '查看',
        onclick: () => {
          const target = view.dom.children[Math.min(at[0] + 1, view.dom.children.length - 1)]
          target.scrollIntoView({ block: 'center' })
          target.animate({ outline: ['3px solid var(--accent)', '3px solid transparent'] }, 1600)
        },
      }))
    }
    box.append(row)
  }
  view.dom.closest('.article').before(box)
  return box
}
