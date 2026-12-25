// 阅读页的评论栏：圈选写意见，交给 AI，看改动，确认。
(() => {
  const $ = (selector, root = document) => root.querySelector(selector)
  const el = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props)
    node.append(...kids.filter((k) => k !== null && k !== undefined && k !== false))
    return node
  }
  const { id } = $('#reader-actions').dataset
  const free = $('#reader-actions').dataset.mode === 'free'
  /** 交给 AI、取回飞书评论只有作者可以；每条评论能做什么由服务给出，见 c.can */
  const owner = $('#reader-actions').dataset.role === 'owner'
  /** 切换编辑时框架会换成新的一个，每次都重新找 */
  const frames = () => [...document.querySelectorAll('.free-frame')]
  const panel = $('#review')
  const list = $('#review-list')
  const foot = $('#review-foot')
  const composer = $('#composer')
  const input = $('textarea', composer)
  const refresh = $('#refresh')
  const mac = /Mac|iP/.test(navigator.platform)
  $('small', composer).textContent = mac ? '⌘ + 回车 添加' : 'Ctrl + 回车 添加'

  let comments = []
  let version = 0
  let newer = 0
  let agent = ''
  let active = ''
  /** 正在写的内容：{ pick } 是新评论，{ editing } 是修改，{ replying } 是回复 */
  let writing = null
  let marker
  let copied = false

  // ── 正文：飞书文档直接操作页面，自由排版通过消息 ──
  const receive = (message) => {
    if (message.type === 'pick') compose({ pick: message.pick }, message.box)
    if (message.type === 'open') {
      toggle(true)
      select(message.id, false)
    }
    if (message.type === 'ready') mark()
  }
  let scrolled = 0
  /** 编辑时不能圈选，也不标记：内容正在变 */
  const idle = { show() {}, focus() {}, clear() {}, destroy() {} }
  if (free) {
    const send = (message) => frames().forEach((f) => f.contentWindow?.postMessage({ aipage: message }, '*'))
    marker = { show: (marks, current) => send({ type: 'show', marks, active: current }), focus: (which) => send({ type: 'focus', id: which }), clear: () => send({ type: 'clear' }), destroy() {} }
    addEventListener('message', (e) => {
      const from = frames().find((f) => f.contentWindow === e.source)
      if (!from || !e.data) return
      if (e.data.aipage) {
        const top = Number(sessionStorage.getItem(`scroll:${id}`) ?? 0)
        if (e.data.aipage.type === 'ready' && top) {
          sessionStorage.removeItem(`scroll:${id}`)
          from.contentWindow.postMessage({ scrollTo: top }, '*')
        }
        receive(e.data.aipage)
      }
      if (typeof e.data.scrolled === 'number') {
        if (writing?.box) placeComposer(writing.box, e.data.scrolled - writing.from)
        scrolled = e.data.scrolled
      }
    })
  } else {
    const attach = () => {
      marker?.destroy()
      const article = $('.article')
      marker = article.classList.contains('is-editing') ? idle : window.createMarker(article, receive)
      if (marker === idle && writing) stop()
      mark()
    }
    marker = idle
    addEventListener('DOMContentLoaded', attach, { once: true })
    // 在阅读和编辑之间切换后，正文是新的一份
    document.addEventListener('article:change', attach)
  }

  /** 框架里的网页看不到评论内容，只知道要标出哪里 */
  const mark = () => {
    const shown = comments.filter((c) => c.state !== 'closed' && c.kind !== 'page' && c.text !== 'gone')
    marker.show(shown.map(({ id, kind, quote, text, line, end_line, nth, total }) => ({ id, kind, quote, text, line, end_line, nth, total })), active)
  }

  // ── 接口 ──
  async function call(method, path, body, quiet = false) {
    const res = await fetch(`/api/v1${path}`, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body && JSON.stringify(body) })
    const data = await res.json()
    if (res.ok) return data
    if (data.error?.code === 'AUTH_REQUIRED' && !quiet) location.href = `/login?next=${encodeURIComponent(location.pathname)}`
    throw Object.assign(new Error([data.error?.message, data.error?.hint].filter(Boolean).join('。')), { link: data.error?.link })
  }
  const act = async (method, path, body) => {
    try {
      const result = await call(method, path, body)
      await load()
      return result
    } catch (err) {
      say(err.message)
      return null
    }
  }
  let sayTimer
  const say = (text) => {
    $('#toast').textContent = text
    clearTimeout(sayTimer)
    sayTimer = setTimeout(() => ($('#toast').textContent = ''), 4500)
  }

  let shown = ''
  async function load(quiet = false) {
    const data = await call('GET', `/documents/${id}/comments`, undefined, quiet)
    if (version && data.version !== version) {
      if (!editing) return renew(data.by_me)
      // 可能是自己刚保存、结果还没有返回；下一次仍然对不上，才是别处改过
      if (newer === data.version) refresh.hidden = false
      newer = data.version
    } else {
      version = data.version
      newer = 0
    }
    const now = JSON.stringify(data)
    if (now === shown) return
    shown = now
    ;({ comments, agent } = data)
    render()
    mark()
  }

  /** 内容有了新版本。正在写东西时不打断，由用户自己刷新；同事正在改时会接连有新版本，也不自动刷新 */
  function renew(byMe) {
    const busy = !byMe || writing || $('dialog[open]') || (!free && !getSelection().isCollapsed) || $('.palette-menu[open]')
    if (busy) return void (refresh.hidden = false)
    reload()
  }
  function reload() {
    if (free) sessionStorage.setItem(`scroll:${id}`, scrolled)
    sessionStorage.setItem('switched', '内容已更新')
    reloadPage()
  }
  refresh.addEventListener('click', async () => {
    // 正在编辑并且有没存的修改时，由编辑器问用户保留哪一份
    try {
      await settle()
      reload()
    } catch {}
  })
  // 自己在网页上的修改，不需要刷新
  document.addEventListener('doc:saved', ({ detail }) => {
    version = Date.parse(detail.updated_at)
    newer = 0
    refresh.hidden = true
  })

  // ── 打开和收起 ──
  function toggle(open, remember = true) {
    document.body.classList.toggle('reviewing', open)
    $('#review-toggle').setAttribute('aria-expanded', String(open))
    if (remember) sessionStorage.setItem(`review:${id}`, open ? '1' : '')
  }
  $('#review-toggle').addEventListener('click', () => toggle(!document.body.classList.contains('reviewing')))
  $('#review-close').addEventListener('click', () => toggle(false))
  toggle(sessionStorage.getItem(`review:${id}`) === '1', false)

  function select(which, scroll = true) {
    active = which
    for (const card of list.querySelectorAll('.comment')) card.classList.toggle('is-active', card.dataset.id === which)
    const card = list.querySelector(`[data-id="${CSS.escape(which)}"]`)
    if (!scroll) card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    if (scroll) marker.focus(which)
    else mark()
  }

  // ── 写意见 ──
  const narrow = matchMedia('(max-width: 860px)')
  function placeComposer(box, moved = 0) {
    if (narrow.matches || !box) return composer.removeAttribute('style')
    const base = free ? frames()[0].getBoundingClientRect() : { left: 0, top: 0 }
    const [width, height] = [composer.offsetWidth, composer.offsetHeight]
    const left = Math.max(12, Math.min(base.left + box.right - width / 2, innerWidth - width - 12))
    let top = base.top + box.bottom + 10 - moved
    if (top + height > innerHeight - 12) top = Math.max(72, Math.min(base.top + box.top - height - 10 - moved, innerHeight - height - 12))
    composer.style.left = `${left}px`
    composer.style.top = `${top}px`
  }
  function compose(what, box) {
    writing = { ...what, box, from: free ? scrolled : scrollY }
    composer.hidden = false
    input.value = what.editing?.notes.at(-1).text ?? ''
    $('.button-primary', composer).textContent = what.editing ? '保存' : what.replying ? '回复' : '添加'
    placeComposer(box)
    if (!box) composer.classList.add('is-centered')
    else composer.classList.remove('is-centered')
    fit()
    input.focus({ preventScroll: true })
  }
  function stop() {
    marker.clear()
    composer.hidden = true
    writing = null
    input.value = ''
  }
  const fit = () => {
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight + 2, 260)}px`
  }
  input.addEventListener('input', fit)
  addEventListener('scroll', () => writing?.box && !free && placeComposer(writing.box, scrollY - writing.from), { passive: true })
  composer.addEventListener('submit', async (e) => {
    e.preventDefault()
    const text = input.value.trim()
    if (!text || !writing) return input.focus()
    const { pick, editing, replying } = writing
    const send = $('.button-primary', composer)
    send.disabled = true
    try {
      if (editing) await call('PUT', `/comments/${editing.id}`, { text })
      else if (replying) await call('POST', `/comments/${replying.id}/replies`, { text })
      else active = (await call('POST', `/documents/${id}/comments`, { text, ...(pick ? { pick, version } : {}) })).id
      stop()
      // 评论栏会盖住正文时不自动打开
      const docked = getComputedStyle(panel).getPropertyValue('--docked').trim() === '1'
      if (docked) toggle(true)
      await load()
      select(active, false)
      if (!docked && !document.body.classList.contains('reviewing')) say(owner ? '已添加。写完点上方的评论，一起交给 AI' : '已添加，作者会看到')
    } catch (err) {
      say(err.message)
    }
    send.disabled = false
  })
  $('[data-cancel]', composer).addEventListener('click', stop)
  composer.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') stop()
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      composer.requestSubmit()
    }
  })
  $('#review-page').addEventListener('click', (e) => compose({}, free ? undefined : e.currentTarget.getBoundingClientRect()))

  // ── 列表 ──
  const button = (text, onclick, className = 'text-button') => el('button', { type: 'button', className, textContent: text, onclick })
  const boxOf = (node) => (free ? undefined : node.getBoundingClientRect())

  /** 没变的部分很长时只留两头 */
  const brief = (text, first, last) => (text.length <= 48 ? text : `${first ? '' : text.slice(0, 18)}…${last ? '' : text.slice(-18)}`)
  function changeOf(c) {
    if (!c.change) return null
    if (c.change.media) return el('p', { className: 'comment-change', textContent: '图已经更新' })
    if (!c.change.parts) return el('p', { className: 'comment-change', textContent: '这一段改动较大' })
    const parts = c.change.parts
    return el('p', { className: 'comment-change' }, ...parts.map(([kind, text], i) =>
      kind === 'same' ? brief(text, i === 0, i === parts.length - 1) : el(kind === 'cut' ? 'del' : 'ins', { textContent: text })))
  }

  function cardOf(c) {
    const card = el('li', { className: `comment is-${c.state}${c.id === active ? ' is-active' : ''}` })
    card.dataset.id = c.id
    const where = c.kind === 'text' ? c.quote.replace(/\s+/g, ' ') : c.label
    const moved = c.text === 'gone' ? '原文已删掉' : c.text === 'changed' && c.kind === 'text' && !c.change ? '原文已修改' : ''
    card.append(el('p', { className: `comment-quote${c.kind === 'text' ? '' : ' is-label'}` }, where, moved && el('i', { textContent: moved })))
    const last = c.notes.at(-1)
    for (const n of c.notes) {
      card.append(el('div', { className: `comment-note is-${n.author}` }, n.author === 'ai' && el('b', { textContent: 'AI' }), n.from === 'feishu' && el('b', { textContent: '飞书' }), n.name && el('b', { textContent: n.name }), el('p', { textContent: n.text })))
      // 改动紧跟在 AI 最后一次的说明后面
      if (n === last && n.author === 'ai') card.append(changeOf(c) ?? '')
    }
    if (last.author !== 'ai' && c.state !== 'draft') card.append(changeOf(c) ?? '')
    const { edit, reply, manage } = c.can
    const write = (text, what) => button(text, (e) => compose(what, boxOf(e.currentTarget)))
    const close = (text, className) => manage && button(text, () => act('PUT', `/comments/${c.id}`, { closed: true }), className)
    const remove = manage && button('删除', () => act('DELETE', `/comments/${c.id}`))
    const actions = {
      draft: () => [edit ? write('修改', { editing: c }) : reply && write('回复', { replying: c }), !edit && close('不用改了'), remove],
      open: () => [el('span', { textContent: agent === 'working' ? 'AI 正在改' : '已交给 AI' }), reply && write('补充', { replying: c }), close('不用改了')],
      done: () => [close('可以了', 'button'), reply && write('回复', { replying: c })],
      closed: () => [manage && button('重新打开', () => act('PUT', `/comments/${c.id}`, { closed: false })), remove],
    }[c.state]().filter(Boolean)
    if (actions.length) card.append(el('div', { className: 'comment-actions' }, ...actions))
    card.addEventListener('click', (e) => {
      if (e.target.closest('button') || !getSelection().isCollapsed) return
      select(c.id)
    })
    return card
  }

  /** 取回同事在飞书里写的评论。先放进草稿，用户看过再决定交不交给 AI */
  async function pull(e) {
    const notice = $('#review-notice')
    e.currentTarget.disabled = true
    notice.hidden = true
    try {
      const { pulled } = await call('POST', `/documents/${id}/comments/pull`)
      await load()
      say(pulled ? `取回 ${pulled} 条。不需要的可以删掉，其余的一起交给 AI` : '飞书里没有新的评论')
    } catch (err) {
      notice.replaceChildren(`${err.message}。`, err.link ? el('a', { href: err.link, target: '_blank', rel: 'noopener', textContent: '去处理' }) : '')
      notice.hidden = false
    }
    render()
  }

  /** 没有 AI 在等的时候，用户把这段话发给任意一个 AI */
  const promptText = () => {
    const open = comments.filter((c) => c.state === 'open')
    const lines = open.map((c, i) => `${i + 1}. ${c.kind === 'page' ? '全文' : `第 ${c.line} 行${c.quote ? `「${c.quote.replace(/\s+/g, ' ').slice(0, 80)}」` : `，${c.label}`}`}：${c.notes.filter((n) => n.author === 'user').at(-1).text}`)
    return `请按我的评论修改《${$('#reader-title').textContent}》。\n\n能运行命令的话，运行 aipage comments ${id} 取回评论和对应的源码，改完提交，再用 aipage reply 逐条回复。\n不能运行命令的话，按下面的内容改，改完输出完整的 HTML。\n\n${lines.join('\n')}`
  }

  function footer() {
    if (!owner) return
    const count = (state) => comments.filter((c) => c.state === state).length
    const [drafts, open, done] = ['draft', 'open', 'done'].map(count)
    const kids = []
    if (agent) kids.push(el('p', { className: `review-agent is-${agent}`, textContent: agent === 'waiting' ? 'AI 在等你的意见' : 'AI 正在按评论修改' }))
    if (drafts) {
      kids.push(button(`交给 AI（${drafts}）`, async () => {
        copied = false
        try {
          await settle()
        } catch {
          return
        }
        // 点下去之前刚到的同事评论还没看过，留到下一次
        const seen = Math.max(...comments.flatMap((c) => c.notes.map((n) => n.at)))
        const sent = await act('POST', `/documents/${id}/comments/submit`, { seen })
        if (sent && agent !== 'waiting') copied = await window.copyText(promptText())
        render()
      }, 'button button-primary'))
    } else if (agent === 'waiting') {
      kids.push(button(done ? '都可以了' : '没有意见', () => act('POST', `/documents/${id}/comments/finish`), 'button button-primary'))
    } else if (open && !agent) {
      kids.push(el('p', { textContent: copied ? '要说的话已经复制，粘贴给 AI 就行。' : '对 AI 说“按评论改”，或把意见发给它。' }), button(copied ? '再复制一次' : '复制意见', async () => {
        copied = await window.copyText(promptText())
        say(copied ? '已复制，粘贴给 AI' : '浏览器不允许复制，直接对 AI 说“按评论改”')
        render()
      }, 'button'))
    } else if (done > 1) kids.push(button('全部可以', () => act('POST', `/documents/${id}/comments/finish`), 'button'))
    foot.replaceChildren(...kids)
  }

  function render() {
    const live = comments.filter((c) => c.state !== 'closed')
    const closed = comments.filter((c) => c.state === 'closed')
    const wasOpen = $('details', list)?.open
    const top = list.scrollTop
    list.replaceChildren(
      live.length ? el('ul', {}, ...live.map(cardOf)) : el('p', { className: 'review-empty', textContent: closed.length ? '评论都处理完了。' : '选中正文里的文字就能提意见。图和表格，把鼠标移上去会出现“评论”。' }),
      ...(closed.length ? [Object.assign(el('details', {}, el('summary', { textContent: `已关闭 ${closed.length}` }), el('ul', {}, ...closed.map(cardOf))), { open: Boolean(wasOpen) })] : []),
      ...(panel.dataset.cloud ? [button('取回飞书里的评论', pull, 'text-button review-pull')] : []),
    )
    list.scrollTop = top
    footer()
    const badge = $('#review-count')
    badge.textContent = live.length
    badge.hidden = !live.length
    badge.classList.toggle('is-new', live.some((c) => c.state === 'done'))
    for (const p of document.querySelectorAll('.publish-comments')) {
      p.textContent = `还有 ${live.length} 条评论没有处理完。`
      p.hidden = !live.length
    }
  }

  // ── 定时看看有没有变化 ──
  const pause = () => (newer ? 1500 : agent || comments.some((c) => c.state === 'open') ? 2500 : 6000)
  let timer
  const poll = async () => {
    clearTimeout(timer)
    if (!document.hidden) await load(true).catch(() => {})
    timer = setTimeout(poll, pause())
  }
  document.addEventListener('visibilitychange', () => document.hidden || poll())
  poll()
  // 流程图画好后位置会变
  if (!free) addEventListener('load', () => setTimeout(mark, 800))
})()
