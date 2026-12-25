// 正文右边的评论：每条是一张卡片，和圈中的那一处对齐，可以收起来。圈选写意见，交给 AI，看改动，确认。
// 屏幕窄、右边放不下时，卡片收进从右边滑出的一栏。
(() => {
  const $ = (selector, root = document) => root.querySelector(selector)
  const el = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props)
    node.append(...kids.filter((k) => k !== null && k !== undefined && k !== false && k !== ''))
    return node
  }
  const ICONS = {
    check: '<path d="m4.500 10.500 3.700 3.700 7.300-8"/>',
    edit: '<path d="m4 16 .8-3.400L13.600 3.800l2.600 2.600-8.800 8.800L4 16Z"/>',
    trash: '<path d="M4 6h12M8 6V4h4v2M6 6l.7 10h6.600L14 6"/>',
    back: '<path d="M7.500 5 4 8.500 7.500 12M4.500 8.500H12a4 4 0 0 1 0 8H8"/>',
    comment: '<path d="M3.500 4.500h13v9.500H9L5.500 17v-3h-2z"/>',
  }
  const svg = (name) => `<svg class="icon" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`
  const { classList } = document.body
  const { id } = $('#reader-actions').dataset
  const free = $('#reader-actions').dataset.mode === 'free'
  /** 交给 AI、取回飞书评论只有作者可以；每条评论能做什么由服务给出，见 c.can */
  const owner = $('#reader-actions').dataset.role === 'owner'
  /** 切换编辑时框架会换成新的一个，每次都重新找 */
  const frames = () => [...document.querySelectorAll('.free-frame')]
  const panel = $('#review')
  const box = $('#review-cards')
  const list = $('#review-list')
  const foot = $('#review-foot')
  const opener = $('#review-open')
  const composer = $('#composer')
  const input = $('textarea', composer)
  const refresh = $('#refresh')
  /** 右边放得下一栏卡片 */
  const wide = matchMedia('(min-width: 1080px)')
  $('small', composer).textContent = /Mac|iP/.test(navigator.platform) ? '⌘ + 回车' : 'Ctrl + 回车'

  let comments = []
  let version = 0
  let newer = 0
  let agent = ''
  let active = ''
  let showClosed = false
  /** 正在写的内容：{ pick } 是新评论，{ editing } 是修改，{ replying } 是回复，都没有时是对全文的意见 */
  let writing = null
  let marker
  let copied = false
  /** 每条评论圈中的地方离页面顶部多远，new 是正在写的那条 */
  let tops = {}
  let pageHeight = 0

  // ── 正文：飞书文档直接操作页面，自由排版通过消息 ──
  const receive = (message) => {
    if (message.type === 'places') {
      // 自由排版的网页在隔离的框架里，报来的只当数字用
      tops = Object.fromEntries(Object.entries(message.tops ?? {}).map(([k, v]) => [k, Number(v)]).filter(([, v]) => Number.isFinite(v)))
      pageHeight = Number(message.height) || 0
      layout()
    }
    if (message.type === 'pick') compose({ pick: message.pick })
    if (message.type === 'open' && message.id) {
      if (!isOpen()) toggle(true)
      select(message.id, false)
    } else if (message.type === 'open') select('', false)
    if (message.type === 'ready') mark()
  }
  let scrolled = 0
  const idle = { show() {}, focus() {}, clear() {}, destroy() {} }
  const send = (message) => frames().forEach((f) => f.contentWindow?.postMessage(message, '*'))
  if (free) {
    marker = {
      show: (marks, current) => send({ aipage: { type: 'show', marks, active: current } }),
      focus: (which) => send({ aipage: { type: 'focus', id: which } }), clear: () => send({ aipage: { type: 'clear' } }), destroy() {},
    }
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
        scrolled = e.data.scrolled
        if (!leading) box.scrollTop = scrolled
      }
    })
  } else {
    const attach = () => {
      marker?.destroy()
      const article = $('.article')
      const editable = article.classList.contains('is-editing')
      if (editable && writing?.pick) stop()
      marker = window.createMarker(article, receive, { pick: !editable })
      mark()
    }
    marker = idle
    addEventListener('DOMContentLoaded', attach, { once: true })
    // 在阅读和编辑之间切换后，正文是新的一份
    document.addEventListener('article:change', attach)
  }

  /** 自由排版的网页自己滚动，卡片跟着它走；鼠标在卡片上滚动时反过来带着网页走 */
  let leading = false
  if (free) {
    for (const event of ['wheel', 'touchmove']) box.addEventListener(event, () => (leading = true), { passive: true })
    panel.addEventListener('pointerleave', () => (leading = false))
    box.addEventListener('scroll', () => leading && wide.matches && send({ scrollTo: box.scrollTop }), { passive: true })
  }

  /** 框架里的网页看不到评论内容，只知道要标出哪里 */
  const mark = () => {
    const shown = comments.filter((c) => (c.state !== 'closed' || showClosed) && c.kind !== 'page' && c.text !== 'gone')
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
  // 自己在网页上的修改，不需要刷新。改过的字可能挪了位置，重新标一次
  document.addEventListener('doc:saved', ({ detail }) => {
    version = Date.parse(detail.updated_at)
    newer = 0
    refresh.hidden = true
    if (!free) mark()
  })

  // ── 展开和收起 ──
  const isOpen = () => (wide.matches ? !classList.contains('review-closed') : classList.contains('review-open'))
  function toggle(open) {
    if (wide.matches) {
      classList.toggle('review-closed', !open)
      document.cookie = `review=${open ? 'open' : 'closed'}; path=/; max-age=31536000; samesite=lax`
    } else classList.toggle('review-open', open)
    arrange()
  }
  opener.addEventListener('click', () => toggle(true))
  $('#review-close').addEventListener('click', () => toggle(false))
  wide.addEventListener('change', () => {
    classList.remove('review-open')
    if (writing) settleComposer()
    arrange()
  })
  addEventListener('resize', () => layout())

  /** 有没有要显示的卡片。没有时正文居中，不留空位 */
  function arrange() {
    const any = list.childElementCount > 0 || Boolean(writing && wide.matches)
    if (any !== classList.contains('has-comments')) classList.toggle('has-comments', any)
    if (!any) classList.remove('review-open')
    opener.hidden = !list.childElementCount || isOpen()
    document.dispatchEvent(new Event('layout:change'))
    layout()
  }

  const GAP = 10
  /**
   * 每张卡片尽量和圈中的地方对齐，挤在一起时往下排。选中的那张一定对齐，前面的让到上面去。
   * 正在写的框：新评论自己占一个位置，回复和修改接在那张卡片下面
   */
  function layout() {
    const cards = [...list.children]
    if (!wide.matches) {
      for (const node of cards) node.style.translate = ''
      composer.style.translate = box.style.minHeight = list.style.height = ''
      return
    }
    // 自由排版的位置从框架顶部算起，卡片上面还有一行标题
    const base = free ? box.getBoundingClientRect().top - frames()[0].getBoundingClientRect().top : box.getBoundingClientRect().top + scrollY
    const attached = (writing?.replying ?? writing?.editing)?.id
    let last = 0
    const items = cards.map((node) => {
      const at = node.dataset.kind === 'page' ? 0 : (tops[node.dataset.id] ?? last + base) - base
      last = Math.max(0, at)
      return { node, at: last, height: node.offsetHeight + (node.dataset.id === attached ? composer.offsetHeight : 0), pivot: node.dataset.id === (attached ?? (writing ? '' : active)) }
    })
    if (writing && !attached) {
      const at = Math.max(0, writing.pick ? (tops.new ?? base) - base : 0)
      const before = items.findIndex((x) => x.at > at)
      items.splice(before < 0 ? items.length : before, 0, { node: composer, at, height: composer.offsetHeight, pivot: true })
    }
    const pivot = items.findIndex((x) => x.pivot)
    if (pivot >= 0) {
      items[pivot].y = items[pivot].at
      for (let i = pivot - 1; i >= 0; i--) items[i].y = Math.min(items[i].at, items[i + 1].y - items[i].height - GAP)
    }
    let floor = 0
    for (const [i, x] of items.entries()) {
      x.y = Math.max(floor, i < pivot || i === pivot ? x.y : x.at)
      floor = x.y + x.height + GAP
      x.node.style.translate = `0 ${Math.round(x.y)}px`
      if (attached && x.node.dataset.id === attached) composer.style.translate = `0 ${Math.round(x.y + x.node.offsetHeight)}px`
    }
    if (free) list.style.height = `${Math.max(pageHeight, floor + 20)}px`
    else box.style.minHeight = `${floor}px`
    // 第一次摆放时不要动画，之后位置变了才滑过去
    requestAnimationFrame(() => requestAnimationFrame(() => {
      for (const { node } of items) node.classList.remove('is-new')
    }))
  }

  function select(which, scroll = true) {
    if (which === active && !scroll) return
    active = which
    for (const card of list.children) card.classList.toggle('is-active', card.dataset.id === which)
    leading = false
    layout()
    if (!wide.matches && which && !scroll) list.querySelector(`[data-id="${CSS.escape(which)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    if (scroll && which) marker.focus(which)
    else mark()
    if (which) showWhole(which)
  }
  /** 圈中的地方看得见、卡片却伸到屏幕下面时，往下滚一点 */
  function showWhole(which) {
    if (!wide.matches || free) return
    const card = list.querySelector(`[data-id="${CSS.escape(which)}"]`)
    const top = box.getBoundingClientRect().top + Number(card?.style.translate.split(' ')[1]?.replace('px', '') ?? 0)
    const over = top + (card?.offsetHeight ?? 0) + foot.offsetHeight + 28 - innerHeight
    if (card && over > 0 && top < innerHeight - 60) scrollBy({ top: Math.min(over, top - 100), behavior: 'smooth' })
  }
  // 点到别处就不再选中。点在正文上由 marker 告诉这里
  document.addEventListener('click', (e) => {
    if (active && !writing && e.target.isConnected && !e.target.closest('.review, .composer, .article, dialog, .review-pill')) select('', false)
  })

  // ── 写意见 ──
  /** 放得下时写在右边那一栏里，放不下时浮在屏幕下方 */
  function settleComposer() {
    const home = wide.matches ? box : document.body
    if (composer.parentElement !== home) home.append(composer)
    composer.classList.add('is-new')
    composer.classList.toggle('is-attached', Boolean(writing.replying || writing.editing))
  }
  function compose(what) {
    if (writing && !what.pick) marker.clear()
    writing = what
    const card = what.replying ?? what.editing
    if (card) active = card.id
    settleComposer()
    composer.hidden = false
    input.value = what.editing?.notes.at(-1).text ?? ''
    input.placeholder = card ? (what.editing ? '' : '回复') : owner ? '想怎么改，或者问一个问题' : '写下你的意见'
    $('.button-primary', composer).textContent = what.editing ? '保存' : what.replying ? '回复' : '评论'
    if (wide.matches) toggleQuietly()
    for (const node of list.children) {
      node.classList.toggle('is-active', node.dataset.id === card?.id)
      node.classList.toggle('is-writing', node.dataset.id === card?.id)
    }
    fit()
    arrange()
    input.focus({ preventScroll: true })
    if (!card && !what.pick && wide.matches) free ? send({ scrollTo: 0 }) : scrollTo({ top: 0, behavior: 'smooth' })
  }
  /** 收着的时候写评论，先展开；不记住，不算用户自己展开的 */
  const toggleQuietly = () => classList.remove('review-closed')
  function stop() {
    marker.clear()
    composer.hidden = true
    writing = null
    input.value = ''
    for (const node of list.children) node.classList.remove('is-writing')
    arrange()
  }
  const fit = () => {
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight + 2, 260)}px`
  }
  input.addEventListener('input', () => {
    fit()
    layout()
  })
  composer.addEventListener('submit', async (e) => {
    e.preventDefault()
    const text = input.value.trim()
    if (!text || !writing) return input.focus()
    const { pick, editing, replying } = writing
    const button = $('.button-primary', composer)
    button.disabled = true
    try {
      if (editing) await call('PUT', `/comments/${editing.id}`, { text })
      else if (replying) await call('POST', `/comments/${replying.id}/replies`, { text })
      else active = (await call('POST', `/documents/${id}/comments`, { text, ...(pick ? { pick, version } : {}) })).id
      await load()
      stop()
      mark()
      if (!isOpen()) say(owner ? '已添加。写完点右下角的评论，一起交给 AI' : '已添加，作者会看到')
    } catch (err) {
      say(err.message)
    }
    button.disabled = false
  })
  $('[data-cancel]', composer).addEventListener('click', stop)
  composer.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') stop()
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      composer.requestSubmit()
    }
  })

  // ── 右上角菜单里的几项 ──
  document.addEventListener('click', (e) => {
    const button = e.target.closest('[data-comment]')
    if (button?.dataset.comment === 'page') compose({})
    if (button?.dataset.comment === 'pull') pull(button)
    if (button?.dataset.comment === 'closed') {
      showClosed = !showClosed
      render()
      mark()
      if (showClosed && !isOpen()) toggle(true)
    }
  })

  /** 取回同事在飞书里写的评论。先放进草稿，用户看过再决定交不交给 AI */
  async function pull(button) {
    button.disabled = true
    say('正在取回')
    try {
      const { pulled } = await call('POST', `/documents/${id}/comments/pull`)
      await load()
      say(pulled ? `取回 ${pulled} 条。不需要的可以删掉，其余的一起交给 AI` : '飞书里没有新的评论')
      if (pulled && !isOpen()) toggle(true)
    } catch (err) {
      say('')
      $('#panel-body').replaceChildren(el('h2', { textContent: '没能取回评论' }), el('p', { textContent: err.message }), ...(err.link ? [el('div', { className: 'dialog-actions' }, el('a', { className: 'button button-primary', href: err.link, target: '_blank', rel: 'noopener', textContent: '去处理' }))] : []))
      $('#panel').dataset.show = 'notice'
      $('#panel').showModal()
    }
    button.disabled = false
  }

  // ── 卡片 ──
  const button = (text, onclick, className = 'text-button') => el('button', { type: 'button', className, textContent: text, onclick })
  const tool = (name, title, onclick) => el('button', { type: 'button', className: 'icon-button', title, ariaLabel: title, innerHTML: svg(name), onclick })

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

  function noteOf(n) {
    const name = n.author === 'ai' ? 'AI' : n.from === 'feishu' ? '飞书里的评论' : (n.name ?? '我')
    const face = el('span', { className: 'comment-face' })
    if (n.face) face.innerHTML = n.face
    else face.append(el('i', { className: `avatar${n.author === 'ai' ? ' is-ai' : n.from ? ' is-feishu' : ''}`, textContent: n.author === 'ai' ? 'AI' : n.from ? '飞' : '我' }))
    return el('div', { className: `comment-note is-${n.author}` }, face, el('p', { className: 'comment-by' }, el('b', { textContent: name }), el('time', { textContent: n.when })), el('p', { className: 'comment-text', textContent: n.text }))
  }

  function cardOf(c) {
    const card = el('li', { className: `comment is-${c.state} is-new` })
    Object.assign(card.dataset, { id: c.id, kind: c.kind })
    const where = c.kind === 'text' ? c.quote.replace(/\s+/g, ' ') : c.label
    const moved = c.text === 'gone' ? '原文已删掉' : c.text === 'changed' && c.kind === 'text' && !c.change ? '原文已修改' : ''
    const last = c.notes.at(-1)
    const notes = c.notes.flatMap((n) => [noteOf(n), ...(n === last ? [changeOf(c)] : [])])
    const { edit, reply, manage } = c.can
    const close = () => act('PUT', `/comments/${c.id}`, { closed: true })
    const closed = c.state === 'closed'
    const tools = [
      c.state === 'draft' && edit && tool('edit', '修改', () => compose({ editing: c })),
      manage && !closed && tool('check', c.state === 'done' ? '可以了' : '不用改了', close),
      manage && closed && tool('back', '重新打开', () => act('PUT', `/comments/${c.id}`, { closed: false })),
      manage && (c.state === 'draft' || closed) && tool('trash', '删除', () => act('DELETE', `/comments/${c.id}`)),
    ]
    const actions = [
      c.state === 'open' && el('span', { className: `comment-state is-${agent || 'open'}`, textContent: agent === 'working' ? 'AI 正在改' : '已交给 AI' }),
      c.state === 'done' && manage && button('可以了', close, 'button button-primary'),
      reply && !closed && button(c.state === 'open' ? '补充' : '回复', () => compose({ replying: c }), 'comment-reply'),
    ].filter(Boolean)
    card.append(
      el('button', { type: 'button', className: 'comment-dot', title: '展开评论', ariaLabel: `评论：${where}`, innerHTML: `${svg('comment')}${c.notes.length > 1 ? c.notes.length : ''}`, onclick: () => (toggle(true), select(c.id)) }),
      el('p', { className: `comment-quote${c.kind === 'text' ? '' : ' is-label'}` }, el('span', { textContent: where }), moved && el('i', { textContent: moved })),
      el('div', { className: 'comment-tools' }, ...tools), ...notes.filter(Boolean),
    )
    if (actions.length) card.append(el('div', { className: 'comment-actions' }, ...actions))
    card.addEventListener('click', (e) => {
      if (e.target.closest('button') || !getSelection().isCollapsed || writing) return
      select(c.id)
    })
    return card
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

  /** 已经画好的卡片。内容没变的不重画，正在看的位置和动画才不会断 */
  const drawn = new Map()
  function render() {
    const live = comments.filter((c) => c.state !== 'closed')
    const closed = comments.length - live.length
    showClosed &&= closed > 0
    const cards = (showClosed ? comments : live).map((c) => {
      const key = JSON.stringify([c, c.state === 'open' && agent])
      const old = drawn.get(c.id)
      if (old?.key === key) return old.node
      const node = cardOf(c)
      if (old) node.style.translate = old.node.style.translate
      drawn.set(c.id, { key, node })
      return node
    })
    for (const node of cards) {
      node.classList.toggle('is-active', node.dataset.id === active)
      node.classList.toggle('is-writing', !composer.hidden && node.dataset.id === (writing?.replying ?? writing?.editing)?.id)
    }
    if (cards.length !== list.childElementCount || cards.some((node, i) => list.children[i] !== node)) list.replaceChildren(...cards)
    footer()
    $('#review-title').textContent = `评论 ${live.length}${showClosed ? `，已关闭 ${closed}` : ''}`
    $('#review-count').textContent = live.length || cards.length
    opener.classList.toggle('is-new', live.some((c) => c.state === 'done'))
    const item = $('[data-comment="closed"]')
    item.hidden = !closed
    $('span', item).textContent = showClosed ? '不看已关闭的评论' : '已关闭的评论'
    $('#closed-count').textContent = closed
    for (const p of document.querySelectorAll('.publish-comments')) {
      p.textContent = `还有 ${live.length} 条评论没有处理完。`
      p.hidden = !live.length
    }
    arrange()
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
