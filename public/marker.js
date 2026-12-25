// 在文章里圈选内容，并标出有评论的地方。
// 飞书文档直接在页面里运行；自由排版的网页在隔离的框架里运行，只能告诉外面圈了什么，看不到评论的内容。
(() => {
  const LINE = '[data-source-line]'
  /** 不属于正文的文字 */
  const SKIP = 'script, style, template, noscript, .article-meta, .code figcaption, .hd-fold, .katex-mathml, .todos input, a[href^="#source-"]'
  const BLOCK = '.image, .diagram, .table-scroll, .file, .embed, img, svg, canvas, video, iframe, table, pre.mermaid'
  const BLANK = /[\s\u200b-\u200d\ufeff]+/g
  const squash = (text) => text.replace(BLANK, '')

  /** pick 为 false 时只标出位置，不能圈选，用在编辑的时候 */
  function createMarker(root, emit, { pick: picking = true } = {}) {
    const events = new AbortController()
    const { signal } = events
    const style = document.createElement('style')
    style.textContent = `::highlight(aipage-comment){text-decoration:underline 2px rgb(234 176 32 / 0.75);text-underline-offset:4px}::highlight(aipage-active){text-decoration:underline 3px rgb(224 140 0);text-underline-offset:4px}
[data-aipage-comment]{outline:2px solid rgb(250 176 5 / 0.6)!important;outline-offset:4px}[data-aipage-comment="active"]{outline-color:rgb(230 150 0)!important}`
    document.head.append(style)

    // 按钮放在独立的样式环境里，不受网页自己的样式影响
    const host = document.createElement('div')
    host.style.cssText = 'position:absolute;top:0;left:0;z-index:2147483000'
    const shadow = host.attachShadow({ mode: 'closed' })
    shadow.innerHTML = `<style>button{position:absolute;display:flex;align-items:center;gap:6px;height:34px;padding:0 13px 0 10px;border:0;border-radius:4px;background:#17171a;color:#fff;font:500 14px/1 "PingFang SC",system-ui,sans-serif;white-space:nowrap;cursor:pointer;box-shadow:0 6px 22px rgb(0 0 0 / .28),0 0 0 1px rgb(255 255 255 / .16)}button:hover{background:#d9381e}button[hidden]{display:none}</style>
<button type="button" hidden><svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M3.500 4.500h13v9.500H9L5.500 17v-3h-2z"/></svg>评论</button>`
    const button = shadow.querySelector('button')
    if (picking) document.documentElement.append(host)

    let picked = null
    let marks = []
    let active = ''
    let places = new Map()
    /** 正在写评论的那一处，写完或取消前一直标着 */
    let pending = null

    /** 正文里的文字依次排开，去掉空白，和源码用同样的方式比较 */
    function read() {
      const nodes = []
      let all = ''
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
        acceptNode: (n) => (n.nodeType === 1 ? (n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP) : NodeFilter.FILTER_ACCEPT),
      })
      while (walker.nextNode()) {
        const node = walker.currentNode
        const text = squash(node.data)
        if (!text) continue
        nodes.push({ node, start: all.length })
        all += text
      }
      return { nodes, all }
    }
    const lineOf = (node) => Number((node.nodeType === 1 ? node : node.parentElement)?.closest(LINE)?.dataset.sourceLine ?? 0)

    /** 去掉空白后的第 count 个字，在原来的文字里是第几个 */
    function rawOffset(data, count) {
      let seen = 0
      for (let i = 0; i < data.length; i++) {
        if (squash(data[i])) {
          if (seen === count) return i
          seen++
        }
      }
      return data.length
    }
    function rangeOf({ nodes }, from, to) {
      const at = (offset) => {
        let [lo, hi] = [0, nodes.length - 1]
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1
          if (nodes[mid].start <= offset) lo = mid
          else hi = mid - 1
        }
        return nodes[lo]
      }
      const [a, b] = [at(from), at(to - 1)]
      const range = document.createRange()
      range.setStart(a.node, rawOffset(a.node.data, from - a.start))
      range.setEnd(b.node, rawOffset(b.node.data, to - 1 - b.start) + 1)
      return range
    }
    function findAll(all, quote) {
      const needle = squash(quote)
      const out = []
      if (needle) for (let i = all.indexOf(needle); i >= 0; i = all.indexOf(needle, i + 1)) out.push(i)
      return out
    }

    // ── 圈选 ──
    const blockOf = (target) => {
      let el = target.closest?.(BLOCK)
      while (el?.parentElement?.closest(BLOCK) && root.contains(el.parentElement.closest(BLOCK))) el = el.parentElement.closest(BLOCK)
      if (!el || !root.contains(el) || !el.closest(LINE)) return null
      const box = el.getBoundingClientRect()
      return box.width >= 80 && box.height >= 48 ? el : null
    }
    const blocksAt = (line) => {
      const found = [...root.querySelectorAll(BLOCK)].filter((el) => lineOf(el) === line)
      return found.filter((el) => !found.some((other) => other !== el && other.contains(el)))
    }

    function pickText() {
      const selection = getSelection()
      if (!selection.rangeCount || selection.isCollapsed) return null
      const range = selection.getRangeAt(0)
      if (!root.contains(range.commonAncestorContainer)) return null
      const index = read()
      let quote = ''
      let [first, last, from] = [null, null, 0]
      for (const { node, start } of index.nodes) {
        if (!range.intersectsNode(node)) continue
        const a = node === range.startContainer ? range.startOffset : 0
        const b = node === range.endContainer ? range.endOffset : node.data.length
        const text = node.data.slice(a, b)
        if (!squash(text)) continue
        if (!first) [first, from] = [node, start + squash(node.data.slice(0, a)).length]
        else if (node.parentElement.closest(LINE) !== last.parentElement.closest(LINE)) quote += '\n'
        last = node
        quote += text
      }
      if (!first) return null
      const all = findAll(index.all, quote)
      const boxes = range.getClientRects()
      const box = boxes[boxes.length - 1] ?? range.getBoundingClientRect()
      return { pick: { quote: quote.trim(), line: lineOf(first), endLine: lineOf(last), nth: Math.max(0, all.indexOf(from)), total: all.length, block: false }, box, range: range.cloneRange() }
    }

    function place(box, corner) {
      button.hidden = false
      const width = button.offsetWidth
      const edge = document.documentElement.clientWidth
      const left = corner ? box.right - width - 8 : box.right - width / 2
      button.style.left = `${Math.max(8, Math.min(left, edge - width - 8)) + scrollX}px`
      button.style.top = `${(corner ? Math.max(box.top, 0) + 8 : box.bottom + 8) + scrollY}px`
    }
    const hide = () => {
      button.hidden = true
      picked = null
    }
    let timer
    let hover
    const settle = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const found = pickText()
        if (found) {
          picked = found
          place(found.box, false)
        } else if (picked && !picked.pick.block) hide()
      }, 180)
    }
    if (picking) document.addEventListener('selectionchange', settle, { signal })
    root.addEventListener('pointerover', (e) => {
      if (!picking || e.pointerType === 'touch' || (picked && !picked.pick.block)) return
      const el = blockOf(e.target)
      if (!el || picked?.el === el) return
      clearTimeout(hover)
      hover = setTimeout(() => {
        if (!el.matches(':hover') || (picked && !picked.pick.block)) return
        const line = lineOf(el)
        const box = el.getBoundingClientRect()
        picked = { pick: { quote: '', line, endLine: line, nth: Math.max(0, blocksAt(line).indexOf(el)), total: 0, block: true }, box, el }
        place(box, true)
      }, 260)
    }, { signal })
    document.addEventListener('pointermove', (e) => {
      if (!picked?.el || e.target === host || picked.el.contains(e.target)) return
      hide()
    }, { signal })
    button.addEventListener('pointerdown', (e) => e.preventDefault())
    button.addEventListener('click', () => {
      if (!picked) return
      const { pick } = picked
      pending = picked.el ? { el: picked.el } : { ranges: [picked.range] }
      paint()
      report()
      emit({ type: 'pick', pick })
      hide()
    })

    // ── 标记 ──
    function find(index, mark) {
      if (mark.kind === 'block') {
        const el = blocksAt(mark.line)[mark.nth] ?? blocksAt(mark.line)[0]
        return el ? { el } : null
      }
      if (mark.text === 'kept') {
        const found = findAll(index.all, mark.quote)
        if (found.length) {
          const length = squash(mark.quote).length
          const far = (i) => Math.abs(lineOf(rangeOf(index, i, i + 1).startContainer) - mark.line)
          const at = found.length === mark.total ? found[mark.nth] : found.reduce((best, i) => (far(i) < far(best) ? i : best))
          return { ranges: [rangeOf(index, at, at + length)] }
        }
      }
      // 文字改过，标出整段
      const els = [...root.querySelectorAll(LINE)].filter((el) => el.dataset.sourceLine >= mark.line && el.dataset.sourceLine <= mark.end_line)
      const inner = els.filter((el) => !els.some((other) => other !== el && el.contains(other)))
      return inner.length ? { ranges: inner.map(selectAll) } : null
    }
    function selectAll(el) {
      const range = document.createRange()
      range.selectNodeContents(el)
      return range
    }

    function paint() {
      for (const el of root.querySelectorAll('[data-aipage-comment]')) delete el.dataset.aipageComment
      for (const [id, place] of places) if (place.el) place.el.dataset.aipageComment = id === active ? 'active' : ''
      if (pending?.el) pending.el.dataset.aipageComment = 'active'
      if (!window.Highlight) return
      const ranges = (want) => [...places].filter(([id]) => (id === active) === want).flatMap(([, p]) => p.ranges ?? [])
      CSS.highlights.set('aipage-comment', new Highlight(...ranges(false)))
      CSS.highlights.set('aipage-active', new Highlight(...ranges(true), ...(pending?.ranges ?? [])))
    }
    function show(next, current = '') {
      // 没有评论时什么都不做，不打扰编辑
      if (!next.length && !marks.length && !pending) return
      marks = next
      active = current
      const index = marks.length ? read() : null
      places = new Map(marks.flatMap((m) => {
        const found = find(index, m)
        return found ? [[m.id, found]] : []
      }))
      paint()
      report()
    }
    const rectsOf = (place) => (place.el ? [place.el.getBoundingClientRect()] : place.ranges.flatMap((r) => [...r.getClientRects()]))

    /** 告诉外面每一处离页面顶部多远，评论卡片按它对齐。收起来看不见的没有位置 */
    function report() {
      const tops = {}
      for (const [id, place] of [...places, ...(pending ? [['new', pending]] : [])]) {
        const box = rectsOf(place).find((r) => r.height)
        if (box) tops[id] = box.top + scrollY
      }
      emit({ type: 'places', tops, height: document.documentElement.scrollHeight })
    }
    // 图片加载好、窗口变窄、收起一节之后，位置都会变
    const resized = new ResizeObserver(() => (places.size || pending) && report())
    resized.observe(root)

    function focus(id) {
      active = id
      paint()
      const place = places.get(id)
      if (!place) return
      const target = place.el ?? (place.ranges[0].startContainer.nodeType === 1 ? place.ranges[0].startContainer : place.ranges[0].startContainer.parentElement)
      // 内容在收起的章节里时，由文章自己的脚本先展开
      target.dispatchEvent(new CustomEvent('aipage-reveal', { bubbles: true }))
      const box = rectsOf(place)[0]
      if (box && (box.top < 90 || box.bottom > innerHeight - 60)) scrollBy({ top: box.top - innerHeight * 0.32, behavior: 'smooth' })
    }
    root.addEventListener('click', (e) => {
      if (!places.size || !getSelection().isCollapsed || e.target.closest('a, button, input, summary')) return
      for (const [id, place] of places) {
        if (rectsOf(place).some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom)) {
          if (place.el) return
          return emit({ type: 'open', id })
        }
      }
      if (active) emit({ type: 'open', id: '' })
    }, { signal })
    const clear = () => {
      if (!pending) return
      pending = null
      getSelection().removeAllRanges()
      paint()
    }
    /** 切换到编辑，或正文换成新的一份时，撤下按钮和标记 */
    function destroy() {
      events.abort()
      clearTimeout(timer)
      clearTimeout(hover)
      resized.disconnect()
      host.remove()
      style.remove()
      for (const el of root.querySelectorAll('[data-aipage-comment]')) delete el.dataset.aipageComment
      window.CSS?.highlights?.clear()
    }
    return { show, focus, clear, destroy }
  }

  if (document.currentScript.dataset.frame === undefined) {
    window.createMarker = createMarker
    return
  }
  addEventListener('DOMContentLoaded', () => {
    if (parent === window) return
    const marker = createMarker(document.body, (message) => parent.postMessage({ aipage: message }, '*'))
    addEventListener('message', (e) => {
      const message = e.source === parent && e.data?.aipage
      if (message?.type === 'show') marker.show(message.marks, message.active)
      if (message?.type === 'focus') marker.focus(message.id)
      if (message?.type === 'clear') marker.clear()
    })
    parent.postMessage({ aipage: { type: 'ready' } }, '*')
  })
})()
