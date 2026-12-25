const $ = (selector, root = document) => root.querySelector(selector)
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]
const setCookie = (name, value) => (document.cookie = `${name}=${value}; path=/; max-age=31536000; samesite=lax`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 失败时抛出带 code、hint 的错误 */
async function api(method, path, body) {
  let res
  try {
    const raw = body instanceof Blob
    res = await fetch(`/api/v1${path}`, {
      method,
      headers: body && !raw ? { 'content-type': 'application/json' } : undefined,
      body: raw ? body : body && JSON.stringify(body),
    })
  } catch {
    throw new Error('连接不上服务，请检查后重试')
  }
  const isJson = res.headers.get('content-type')?.includes('json')
  const data = isJson ? await res.json() : await res.text()
  if (res.ok) return data
  const { code, message, hint } = data.error ?? {}
  if (code === 'AUTH_REQUIRED') {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`
    return new Promise(() => {}) // 页面即将跳转，不再继续
  }
  throw Object.assign(new Error(message ?? '请求失败，请稍后重试'), { code, hint })
}

// 第一次登录：飞书的确认页在新标签页打开，当前页面去等结果
for (const link of $$('[data-connect]')) {
  link.addEventListener('click', () => setTimeout(() => (location.href = link.dataset.connect), 100))
}
if ($('#waiting')) {
  const say = (text, bad) => {
    $('#waiting-state').textContent = text
    $('#waiting-state').classList.toggle('is-bad', Boolean(bad))
  }
  $('#waiting-open').addEventListener('click', () => say('等待确认'))
  ;(async () => {
    for (;;) {
      const { state, error } = await fetch('/auth/connect/status').then((r) => r.json()).catch(() => ({}))
      if (state === 'ready') {
        say('已确认，正在继续')
        return location.replace($('#waiting').dataset.next)
      }
      if (state === 'failed') say(error, true)
      await sleep(1500)
    }
  })()
}

const isTyping = (e) => e.target.closest('input, textarea, select, [contenteditable]')
const showError = (err) => {
  const box = $('#page-error')
  if (box) box.textContent = err ? [err.message, err.hint].filter(Boolean).join('。') : ''
}

// ── 深浅色 ──
for (const button of $$('[data-theme-toggle]')) {
  button.addEventListener('click', () => {
    const root = document.documentElement
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
    root.dataset.theme = dark ? 'light' : 'dark'
    setCookie('theme', root.dataset.theme)
  })
}

// ── 复制 ──
/** 用 http 打开服务器上的网站时，浏览器不提供剪贴板接口，改用旧的方式。返回是否成功 */
async function copyText(text) {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {}
  }
  const box = Object.assign(document.createElement('textarea'), { value: text, readOnly: true })
  box.style.cssText = 'position:fixed;top:0;opacity:0'
  // 弹窗打开时，弹窗外的元素不能获得焦点
  const parent = document.querySelector('dialog[open]') ?? document.body
  parent.append(box)
  box.select()
  const done = document.execCommand('copy')
  box.remove()
  return done
}

window.copyText = copyText

/** 复制不了时选中文字，按一下快捷键就能复制 */
function selectText(element) {
  getSelection().selectAllChildren(element)
  return /Mac|iP/.test(navigator.platform) ? '按 ⌘C 复制' : '按 Ctrl+C 复制'
}

for (const button of $$('.copyable [data-copy]')) {
  button.addEventListener('click', async () => {
    const code = $('code', button.parentElement)
    button.textContent = (await copyText(code.textContent)) ? '已复制' : selectText(code)
    setTimeout(() => (button.textContent = '复制'), 2400)
  })
}

let toastTimer
function toast(text, time = 3200) {
  const box = $('#toast')
  if (!box) return
  box.textContent = text
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (box.textContent = ''), time)
}

// ── 缩略图：里面的页面按固定宽度渲染，这里算出缩放比例 ──
const fit = new ResizeObserver((entries) => {
  for (const { target, contentRect } of entries) target.style.setProperty('--scale', (contentRect.width + 1) / target.dataset.width) // 多 1px，避免取整后右边露出白线
})
for (const sheet of $$('.sheet')) fit.observe(sheet)

for (const button of $$('[data-copy-guide]')) {
  button.addEventListener('click', async () => {
    try {
      if (!(await copyText(await api('GET', '/guide?chat=1')))) throw new Error('浏览器不允许复制，请换用 Chrome，或通过 https 打开')
      toast('已复制。粘贴给 AI，再说你要写什么')
    } catch (err) {
      showError(err)
    }
  })
}

// ── 新建 ──
const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const blank = ({ mode, style, palette }) => `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
${mode === 'feishu' && palette ? `<meta name="palette" content="${escapeHtml(palette)}">\n` : ''}${mode === 'free' ? `<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="mode" content="free">\n${style ? `<meta name="style" content="${escapeHtml(style)}">\n` : ''}` : ''}<title>未命名文档</title>
</head>
<body>
${mode === 'free' ? '<header class="cover">\n  <h1>标题</h1>\n  <p class="lead">一两句话说清楚这页讲什么</p>\n</header>\n<main>\n<section>\n  <h2>小标题</h2>\n  <p>正文</p>\n</section>\n</main>' : '<p></p>'}
</body>
</html>
`
async function create(html) {
  const doc = await api('POST', '/documents', { html })
  location.href = `/d/${doc.id}/#edit`
}
for (const button of $$('[data-new]')) {
  button.addEventListener('click', async () => {
    try {
      const { settings } = await api('GET', '/me')
      await create(blank(settings))
    } catch (err) {
      showError(err)
    }
  })
}

/** 打开着的编辑器，由 editor.js 提供 */
let editing
/** 离开、下载或转换之前，先把修改存好 */
const settle = async () => editing?.settle()

if ($('#doc-list')) setupHome()
if ($('#templates')) setupTemplates()
if ($('.reader-main')) setupReader()
if ($('#view-switch')) setupEditing()
if ($('#mode-switch')) setupSwitch()
if ($('#publish')) setupPublish()

// ───────────────────────── 首页 ─────────────────────────
function setupHome() {
  const stage = $('#mode')
  const describe = () => {
    for (const field of $$('.field', stage)) $('.look', field).textContent = $('.tiles input:checked', field).dataset.look
  }
  /** 新页面加载好再换上，避免闪白 */
  function show(field, src) {
    const old = $$('iframe', field).at(-1)
    const next = old.cloneNode()
    next.style.opacity = 0
    next.removeAttribute('loading')
    next.addEventListener('load', () => {
      next.style.opacity = 1
      setTimeout(() => $$('iframe', field).filter((f) => f !== next && f.compareDocumentPosition(next) & 4).forEach((f) => f.remove()), 400)
    })
    next.src = src
    old.after(next)
  }
  /** 换一侧展开：海报先滑出画面，在画面外换好位置和大小，再从底部升上来 */
  let turns = 0
  async function turn(mode) {
    const current = ++turns
    const moving = !matchMedia('(prefers-reduced-motion: reduce)').matches
    const sheets = $$('.sheet', stage)
    const parts = $$('.field-more, .field-switch', stage)
    if (moving) {
      const leave = { duration: 220, easing: 'cubic-bezier(0.5, 0, 0.9, 0.5)', fill: 'forwards' }
      const leaving = [...sheets.map((el) => el.animate({ translate: '0 108%' }, leave)), ...parts.map((el) => el.animate({ opacity: 0 }, leave))]
      await Promise.all(leaving.map((a) => a.finished.catch(() => {})))
    }
    // 滑出的过程中又点了另一侧，由后一次接手
    if (current !== turns) return
    stage.dataset.mode = mode
    for (const el of [...sheets, ...parts]) for (const a of el.getAnimations()) if (!(a instanceof CSSTransition)) a.cancel()
    if (!moving) return
    for (const el of sheets) el.animate({ translate: ['0 108%', '0 0'] }, { duration: 850, delay: el.closest('.field').dataset.field === mode ? 0 : 90, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'backwards' })
    for (const el of parts) el.animate({ opacity: [0, 1] }, { duration: 380, delay: 200, fill: 'backwards' })
  }
  const demos = { gazette: 'article', grid: 'proposal', manual: 'guide', ledger: 'report', poster: 'launch', night: 'story' }

  stage.addEventListener('change', async (e) => {
    const { name, value, dataset } = e.target
    const data = Object.fromEntries(new FormData(stage))
    if (name === 'mode') turn(value)
    describe()
    if (name !== 'mode') {
      const field = e.target.closest('.field')
      field.style.setProperty('--field', dataset.field)
      if (dataset.on) field.style.setProperty('--on', dataset.on)
      show(field, name === 'palette' ? `/templates/feishu/weekly?palette=${value}` : `/templates/free/${demos[value || 'poster']}?style=${value || 'poster'}`)
    }
    try {
      await api('PUT', '/settings', { mode: data.mode, style: data.style, palette: data.palette })
      showError()
    } catch (err) {
      showError(err)
    }
  })
  // 收窄的那一侧，点任意位置都能选中
  for (const field of $$('.field', stage)) {
    field.addEventListener('click', () => {
      if (field.dataset.field !== stage.dataset.mode) $('.field-pick input', field).click()
    })
  }
  describe()

  const list = $('#doc-list')
  const filter = $('#filter')
  const sort = $('#sort')
  function arrange() {
    const words = filter.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const kind = $('[name="kind"]:checked').value
    const docs = $$('.doc', list)
    let shown = 0
    for (const doc of docs) {
      const text = `${doc.dataset.title} ${doc.dataset.excerpt}`.toLowerCase()
      doc.hidden = !words.every((w) => text.includes(w)) || Boolean(kind && doc.dataset.mode !== kind)
      if (!doc.hidden) shown++
    }
    const by = {
      updated: (a, b) => b.dataset.updated - a.dataset.updated,
      created: (a, b) => b.dataset.created - a.dataset.created,
      title: (a, b) => a.dataset.title.localeCompare(b.dataset.title, 'zh-CN', { numeric: true }),
    }[sort.value]
    // 用 order 排序，不移动节点，否则里面的缩略图会全部重新加载
    docs.toSorted(by).forEach((doc, i) => (doc.style.order = i))
    $('#count').textContent = docs.length
    $('#docs').toggleAttribute('data-empty', docs.length === 0)
    $('#no-match').hidden = !docs.length || shown > 0
  }
  filter.addEventListener('input', arrange)
  sort.addEventListener('change', arrange)
  $('.tabs').addEventListener('change', arrange)

  list.addEventListener('click', async (e) => {
    const row = e.target.closest('.doc')
    if (!e.target.closest('[data-action="delete"]')) return
    const dialog = $('#confirm-delete')
    $('#confirm-title').textContent = `删除《${row.dataset.title}》？`
    dialog.returnValue = ''
    dialog.showModal()
    dialog.addEventListener('close', async () => {
      if (dialog.returnValue !== 'delete') return
      try {
        await api('DELETE', `/documents/${row.dataset.id}`)
        row.remove()
        arrange()
        showError()
      } catch (err) {
        showError(err)
      }
    }, { once: true })
  })

  addEventListener('keydown', (e) => {
    if (e.key === '/' && !isTyping(e)) {
      e.preventDefault()
      filter.focus()
    }
  })
  arrange()
}

// ───────────────────────── 模板 ─────────────────────────
function setupTemplates() {
  // 两组模板各有一排选项：飞书文档换配色，自由排版换风格
  for (const group of $$('.gallery')) {
    const options = $('.tiles', group)
    const apply = () => {
      const picked = $('input:checked', options)
      $('.look', group).textContent = picked.dataset.look
      for (const card of $$('.template', group)) {
        const frame = $('iframe', card)
        card.dataset.look = picked.value || frame.dataset.default
        const url = `/templates/${frame.dataset.mode}/${frame.dataset.template}?${picked.name}=${card.dataset.look}`
        if (frame.getAttribute('src') !== url) frame.src = url
        $('[data-view]', card).href = url
      }
    }
    options.addEventListener('change', apply)
    apply()
  }

  for (const button of $$('[data-use]')) {
    button.addEventListener('click', async () => {
      const { use, mode } = button.dataset
      const { look } = button.closest('.template').dataset
      button.disabled = true
      try {
        await create(await api('GET', `/templates/${use}?mode=${mode}&${mode === 'free' ? 'style' : 'palette'}=${look}`))
      } catch (err) {
        showError(err)
        button.disabled = false
      }
    })
  }
}

// ───────────────────────── 阅读页 ─────────────────────────
function setupReader() {
  const scrolled = new IntersectionObserver((entries) => $('.reader-bar').classList.toggle('is-scrolled', !entries.at(-1).isIntersecting), { rootMargin: '-54px 0px 0px' })
  const watchTitle = () => {
    scrolled.disconnect()
    if ($('.article-header h1')) scrolled.observe($('.article-header h1'))
  }
  watchTitle()
  document.addEventListener('article:change', watchTitle)

  // 切换写作方式、恢复旧版本后页面会刷新，刷新后再提示
  const message = sessionStorage.getItem('switched')
  sessionStorage.removeItem('switched')
  if (message) toast(message, 6000)

  // 没有登录的访客没有文档列表
  if (!$('#rail')) return
  const narrow = matchMedia('(max-width: 860px)')
  const filter = $('#rail-filter')
  const items = $$('#rail-list li')
  $('[aria-current]', $('#rail'))?.scrollIntoView({ block: 'nearest' })

  const toggleRail = () => {
    if (narrow.matches) return document.body.classList.toggle('rail-open')
    setCookie('rail', document.body.classList.toggle('rail-closed') ? 'closed' : 'open')
  }
  for (const b of $$('[data-rail-toggle]')) b.addEventListener('click', toggleRail)

  filter.addEventListener('input', () => {
    const query = filter.value.trim().toLowerCase()
    for (const li of items) li.hidden = !li.textContent.toLowerCase().includes(query)
  })
  filter.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') items.find((li) => !li.hidden)?.querySelector('a').click()
    if (e.key === 'Escape') filter.blur()
  })

  // J / K 切换上下篇，/ 查找文档
  addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e) || $('dialog[open]')) return
    if (e.key === 'j') $('.pager-next')?.click()
    if (e.key === 'k') $('.pager-prev')?.click()
    if (e.key === 'Escape') document.body.classList.remove('rail-open')
    if (e.key === '/') {
      e.preventDefault()
      const hidden = narrow.matches ? !document.body.classList.contains('rail-open') : document.body.classList.contains('rail-closed')
      if (hidden) toggleRail()
      filter.focus()
    }
  })
}

// ───────────────────────── 阅读和编辑 ─────────────────────────
/** 刷新后仍然留在编辑模式 */
function reloadPage() {
  if (editing) history.replaceState(null, '', `${location.pathname}#edit`)
  location.reload()
}

function setupEditing() {
  const box = $('#view-switch')
  const { id, mode } = $('#reader-actions').dataset
  const input = (view) => $(`input[value="${view}"]`, box)
  const load = () => import('/static/editor.js')
  // 自由排版在框架里显示，记着滚动到哪里，切换后停在原处
  addEventListener('message', (e) => {
    const frame = $('.free-frame')
    if (frame && e.source === frame.contentWindow && typeof e.data?.scrolled === 'number') frame.dataset.scrolled = e.data.scrolled
  })

  async function setView(view) {
    if ((view === 'edit') === Boolean(editing) || box.classList.contains('is-busy')) return
    input(view).checked = true
    box.classList.add('is-busy')
    try {
      if (view === 'edit') {
        editing = await (await load()).startEditing({ id, mode })
        history.replaceState(null, '', '#edit')
      } else {
        await editing.stop()
        editing = undefined
        history.replaceState(null, '', location.pathname)
      }
    } catch (err) {
      input(editing ? 'edit' : 'read').checked = true
      toast([err.message, err.hint].filter(Boolean).join('。'), 6000)
    } finally {
      box.classList.remove('is-busy')
    }
  }
  box.addEventListener('change', (e) => setView(e.target.value))
  box.addEventListener('pointerenter', load, { once: true })
  const fromHash = () => location.hash === '#edit' && setView('edit')
  addEventListener('hashchange', fromHash)
  fromHash()
}

// ── 换配色、换风格 ──
for (const button of $$('.palette-list :is([data-palette], [data-style])')) {
  button.addEventListener('click', async () => {
    const [[name, value]] = Object.entries(button.dataset)
    try {
      await settle()
      await api('PUT', `/documents/${$('#reader-actions').dataset.id}/${name}`, { [name]: value })
      reloadPage()
    } catch (err) {
      toast(err.message)
    }
  })
}
addEventListener('click', (e) => {
  const menu = $('.palette-menu[open]')
  if (menu && !menu.contains(e.target)) menu.open = false
})

// ───────────────────────── 切换写作方式 ─────────────────────────
function setupSwitch() {
  const box = $('#mode-switch')
  const dialog = $('#switch')
  const current = $('input:checked', box)
  const other = $$('input', box).find((input) => input !== current)
  const label = (input) => input.getAttribute('aria-label')

  async function change(use) {
    box.classList.add('is-busy')
    try {
      await settle()
      const { lost } = await api('POST', `/documents/${$('#reader-actions').dataset.id}/mode`, { mode: other.value, use })
      sessionStorage.setItem('switched', `已换成${label(other)}${lost.length ? `，没能带过去：${lost.join('、')}` : ''}。随时可以切回${label(current)}`)
      reloadPage()
    } catch (err) {
      box.classList.remove('is-busy')
      current.checked = true
      if (err.code === 'EDITED') dialog.showModal()
      else toast([err.message, err.hint].filter(Boolean).join('。'))
    }
  }
  other.addEventListener('change', () => change())
  dialog.addEventListener('click', (e) => {
    const use = e.target.closest('[data-use]')?.dataset.use
    if (use || e.target === dialog || e.target.closest('[data-close]')) dialog.close()
    if (use) change(use)
  })
}

// ───────────────────────── 转成飞书文档 ─────────────────────────
function setupPublish() {
  const dialog = $('#publish')
  const { id } = $('#reader-actions').dataset
  const box = $('#publish-plan')
  const updateButton = $('#publish-update')
  const show = (state) => (dialog.dataset.state = state)
  const fail = (err) => {
    $('#publish-error').textContent = err.message
    $('#publish-hint').textContent = err.hint ?? ''
    show('failed')
  }
  const make = (tag, className, ...kids) => {
    const node = document.createElement(tag)
    node.className = className
    node.append(...kids)
    return node
  }

  async function watch() {
    for (;;) {
      let cloud
      try {
        ;({ cloud } = await api('GET', `/documents/${id}`))
      } catch {
        await sleep(2000)
        continue
      }
      if (cloud.state === 'publishing') {
        show('working')
        $('#publish-stage').textContent = cloud.stage || '准备中'
        $('#publish-progress').value = cloud.progress
        await sleep(700)
        continue
      }
      if (cloud.state === 'failed') return fail({ message: cloud.error })
      const notes = cloud.notes ?? []
      $('#publish-link').href = cloud.url
      $('#publish-summary').textContent = notes.length ? '飞书文档已经写好，但有些内容没有写进去：' : '飞书文档已经写好。'
      $('#publish-notes').replaceChildren(...notes.map((n) => make('li', '', n)))
      box.replaceChildren()
      box.dataset.outdated = ''
      updateButton.hidden = true
      $('#publish-open').innerHTML = '打开飞书<i>文档</i>'
      return show('done')
    }
  }

  // ── 更新之前，先看看会改哪些地方 ──
  let choices = {}
  let conflicts = []
  const ready = () => (updateButton.disabled = conflicts.some((c) => !choices[c.id]))
  function conflictOf(c) {
    const option = (side, label, text, none) => {
      const input = Object.assign(document.createElement('input'), { type: 'radio', name: `use-${c.id}`, value: side, checked: choices[c.id] === side })
      input.addEventListener('change', () => {
        choices[c.id] = side
        ready()
      })
      return make('label', '', input, make('span', '', make('b', '', label), text || none))
    }
    return make('fieldset', 'conflict', option('here', '用这里的', c.here, '（删掉这一段）'), option('feishu', '保留飞书的', c.there, '（飞书里删掉了）'))
  }
  function drawPlan({ edited, added, removed, comments, kept, conflicts: found }) {
    conflicts = found
    const counts = [edited && `更新 ${edited} 处`, added && `新增 ${added} 处`, removed && `删除 ${removed} 处`].filter(Boolean)
    $('#publish-summary').textContent = counts.length ? `会${counts.join('、')}，其余内容不动。` : found.length ? '只有下面这些地方需要你决定。' : '内容没有变化，不需要更新。'
    const parts = []
    if (found.length) {
      const all = (side, label) => {
        const button = make('button', 'text-button', label)
        button.type = 'button'
        button.addEventListener('click', () => {
          for (const c of conflicts) choices[c.id] = side
          drawPlan({ edited, added, removed, comments, kept, conflicts })
        })
        return button
      }
      parts.push(make('p', 'plan-title', `${found.length} 处在飞书里也改过，用哪一边？`, ...(found.length > 1 ? [all('here', '都用这里的'), all('feishu', '都保留飞书的')] : [])), ...found.map(conflictOf))
    }
    if (comments) parts.push(make('p', 'plan-warn', `飞书里有 ${comments} 条评论会随着删掉的内容一起消失。`))
    if (kept.length) {
      const how = { edited: '改过', removed: '删掉了', added: '新加了' }
      parts.push(make('details', 'plan-kept', make('summary', '', `飞书里有 ${kept.length} 处不一样，会保留`), make('ul', '', ...kept.slice(0, 30).map((k) => make('li', '', `${how[k.how]}：${k.text || '图片或表格'}`)))))
    }
    box.replaceChildren(...parts)
    ready()
  }
  async function loadPlan() {
    if (!box.dataset.outdated) return
    $('#publish-summary').textContent = '正在和飞书文档比对'
    updateButton.disabled = true
    try {
      const { plan } = await api('POST', `/documents/${id}/publish`, { preview: true })
      if (plan) return drawPlan(plan)
      $('#publish-summary').textContent = '会重新写一遍这篇飞书文档。'
    } catch (err) {
      if (err.code === 'FEISHU_LOGIN_REQUIRED') return show('login')
      $('#publish-summary').textContent = [err.message, err.hint].filter(Boolean).join('。')
    }
    updateButton.disabled = false
  }

  dialog.addEventListener('click', async (e) => {
    if (e.target === dialog || e.target.closest('[data-close]')) return dialog.close()
    const button = e.target.closest('[data-publish]')
    if (!button) return
    show('working')
    $('#publish-stage').textContent = '准备中'
    $('#publish-progress').value = 0
    try {
      await settle()
      await api('POST', `/documents/${id}/publish`, { as_new: button.dataset.publish === 'new', choices, folder: $('#publish-folder').value })
      await watch()
    } catch (err) {
      if (err.code === 'CLOUD_CHANGED') {
        // 打开弹窗之后，飞书那边又有人改了
        show('done')
        loadPlan()
      } else if (err.code === 'FEISHU_LOGIN_REQUIRED') show('login')
      else fail(err)
    }
  })

  const openDialog = () => {
    dialog.showModal()
    choices = {}
    if (dialog.dataset.state === 'done') loadPlan()
  }
  $('#publish-open').addEventListener('click', openDialog)
  // 编辑后飞书文档就不是最新的了
  document.addEventListener('doc:saved', ({ detail: { cloud } }) => {
    if (dialog.dataset.state !== 'done' || !cloud.outdated) return
    $('#publish-summary').textContent = '转换之后又有修改，还没有同步到飞书文档。'
    box.dataset.outdated = '1'
    updateButton.hidden = false
  })
  if (dialog.dataset.state === 'working') watch()
  if (location.hash === '#publish') {
    history.replaceState(null, '', location.pathname)
    openDialog()
  }
}
