// 在自由排版的网页里直接改文字。只在编辑时由服务加入，运行在没有本站身份的沙盒里，改动通过消息交给外面的页面保存。
// 可以改的文字由 src/free/edit.ts 加上了 data-edit 编号；data-split 的段落可以按回车拆开
;(() => {
  const css = `
[data-edit] { cursor: text; outline: 1px dashed transparent; outline-offset: 3px; border-radius: 2px; transition: outline-color 0.15s; }
[data-edit]:hover { outline-color: color-mix(in srgb, currentColor 45%, transparent); }
[data-edit]:focus { outline: 2px solid #d9381e; }
[data-edit]:empty::before { content: "\\200b"; }`
  const post = (edit) => parent.postMessage({ edit }, '*')
  const regionOf = (node) => (node?.nodeType === 1 ? node : node?.parentElement)?.closest('[data-edit]')
  const groupOf = (id) => [...document.querySelectorAll(`[data-edit="${id}"]`)]
  const contentOf = (el) => (el.textContent.trim() || el.querySelector('img') ? el.innerHTML : '')

  // ── 撤销：每一步记下这组段落改之前和之后的样子 ──
  const undone = []
  const done = []
  /** 段落的位置用它前面的节点来记，整组删掉以后也能放回去 */
  const places = new Map()
  const snapshot = (id) => groupOf(id).map((el) => el.outerHTML)
  function place(id) {
    const [first] = groupOf(id)
    if (first && !places.has(id)) {
      const mark = document.createComment('')
      first.before(mark)
      places.set(id, mark)
    }
  }
  function restore(id, parts) {
    for (const el of groupOf(id)) el.remove()
    const holder = document.createElement('template')
    // 表格里的内容在 template 里才能正确解析
    holder.innerHTML = parts.join('')
    const els = [...holder.content.children]
    places.get(id).after(...els)
    els.forEach(prepare)
    if (els[0]) caret(els.at(-1), false)
    report(id)
  }
  const report = (id) => post({ region: id, parts: groupOf(id).map(contentOf) })

  let burst
  /** 连续输入合成一步 */
  function record(id, change, kind = 'step') {
    place(id)
    const now = Date.now()
    if (kind === 'type' && burst?.id === id && now - burst.at < 900) burst.at = now
    else {
      burst = kind === 'type' ? { id, at: now } : undefined
      done.push({ id, before: snapshot(id) })
    }
    undone.length = 0
    change?.()
  }
  function travel(from, to) {
    const step = from.pop()
    if (!step) return
    burst = undefined
    to.push({ id: step.id, before: snapshot(step.id) })
    restore(step.id, step.before)
  }

  function caret(el, start = true) {
    el.focus()
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(start)
    getSelection().removeAllRanges()
    getSelection().addRange(range)
  }
  /** 光标到段落一端之间没有文字 */
  function atEdge(el, start) {
    const selection = getSelection()
    if (!selection.isCollapsed) return false
    const range = document.createRange()
    range.selectNodeContents(el)
    start ? range.setEnd(selection.anchorNode, selection.anchorOffset) : range.setStart(selection.anchorNode, selection.anchorOffset)
    return !range.toString().trim()
  }
  const insert = (text) => document.execCommand('insertText', false, text)

  function split(el) {
    const selection = getSelection()
    selection.deleteFromDocument()
    const range = document.createRange()
    range.setStart(selection.anchorNode, selection.anchorOffset)
    range.setEnd(el, el.childNodes.length)
    const next = el.cloneNode(false)
    next.removeAttribute('id')
    next.append(range.extractContents())
    if (!next.textContent.trim()) next.textContent = ''
    if (!el.textContent.trim()) el.textContent = ''
    el.after(next)
    prepare(next)
    caret(next)
  }
  function merge(el, previous) {
    const at = previous.childNodes.length
    previous.append(...el.childNodes)
    el.remove()
    previous.focus()
    getSelection().collapse(previous, at)
  }

  function prepare(el) {
    el.contentEditable = 'true'
    el.spellcheck = false
  }

  // 先于网页自己的脚本处理，输入时不会触发它的快捷键
  addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey
    const key = e.key.toLowerCase()
    if (mod && key === 's') {
      e.preventDefault()
      return post('save')
    }
    if (mod && (key === 'z' || key === 'y')) {
      e.preventDefault()
      e.stopImmediatePropagation()
      return key === 'y' || e.shiftKey ? travel(undone, done) : travel(done, undone)
    }
    const el = regionOf(getSelection().anchorNode)
    if (!el || !el.contains(document.activeElement)) return
    e.stopImmediatePropagation()
    if (e.isComposing) return
    const id = el.dataset.edit
    if (key === 'escape') return el.blur()
    if (key === 'enter') {
      e.preventDefault()
      if (el.hasAttribute('data-split') && !e.shiftKey) {
        record(id, () => split(el))
        report(id)
      } else document.execCommand('insertLineBreak')
      return
    }
    if (key === ' ' && el.closest('summary')) {
      e.preventDefault()
      return insert(' ')
    }
    const previous = el.previousElementSibling
    if (key === 'backspace' && el.hasAttribute('data-split') && atEdge(el, true)) {
      const joined = previous?.dataset.edit === id
      const blank = !el.textContent.trim()
      if (!joined && !blank) return
      e.preventDefault()
      record(id, () => {
        if (joined) return merge(el, previous)
        const target = regionOf(previous) ?? previous?.querySelector?.('[data-edit]:last-of-type')
        el.remove()
        if (target) caret(target, false)
      })
      report(id)
    }
  }, true)
  for (const type of ['keyup', 'keypress']) addEventListener(type, (e) => regionOf(e.target) && e.stopImmediatePropagation(), true)

  addEventListener('beforeinput', (e) => {
    const el = regionOf(e.target)
    if (!el) return
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      e.preventDefault()
      return e.inputType === 'historyUndo' ? travel(done, undone) : travel(undone, done)
    }
    record(el.dataset.edit, undefined, 'type')
  }, true)
  addEventListener('input', (e) => {
    const el = regionOf(e.target)
    if (el) report(el.dataset.edit)
  }, true)
  // 只粘贴文字，不带别处的样式
  addEventListener('paste', (e) => {
    const page = e.clipboardData.getData('text/plain')
    if (/^\s*(?:```\w*\s*)?(?:<!--[\s\S]*?-->\s*)?(?:<!doctype html|<html[\s>])/i.test(page)) {
      e.preventDefault()
      e.stopImmediatePropagation()
      return post({ page })
    }
    const el = regionOf(e.target)
    if (!el) return
    e.preventDefault()
    e.stopImmediatePropagation()
    insert(e.clipboardData.getData('text/plain').replace(/\s*\n\s*/g, ' '))
  }, true)
  addEventListener('drop', (e) => regionOf(e.target) && e.preventDefault(), true)
  // 改文字时点到链接不跳转，按住 ⌘ 或 Ctrl 才打开
  addEventListener('click', (e) => {
    const link = e.target.closest?.('a[href]')
    if (link && !e.metaKey && !e.ctrlKey) e.preventDefault()
  }, true)

  addEventListener('DOMContentLoaded', () => {
    document.head.append(Object.assign(document.createElement('style'), { textContent: css }))
    document.querySelectorAll('[data-edit]').forEach(prepare)
  })
})()
