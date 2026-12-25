// 在网页上编辑，由 app.js 在切换到编辑模式时加载。api、$、toast 来自 app.js。
// 这里负责打开、自动保存和切回阅读；飞书文档的编辑器在 editor-doc.js，自由排版在网页自己的框架里改（free-edit.js）

const SAVE_AFTER = 700
/** 一直在输入时，最多隔这么久也存一次 */
const SAVE_AT_LEAST = 5000
/** 浏览器在关闭页面时最多还能发出这么多内容 */
const KEEPALIVE_BYTES = 60_000

/** @returns {{ change, settle, finish, close }} collect 给出要提交的内容，saved 在每次保存后调用 */
function createSaver({ id, base, collect, saved }) {
  const state = $('#save-state')
  const path = `/documents/${id}/content`
  const events = new AbortController()
  const { signal } = events
  /** 每改一次加一，用来判断保存期间又改过没有 */
  let version = 0
  let stored = 0
  let running
  let timer
  let since = 0
  let failures = 0
  let blocked = false
  let edited = false

  const dirty = () => version !== stored
  const show = (text, bad = false) => {
    state.textContent = text
    state.classList.toggle('is-bad', bad)
  }
  function schedule(delay) {
    clearTimeout(timer)
    timer = setTimeout(() => save().catch(() => {}), delay)
  }
  function change() {
    version++
    edited = true
    since ||= Date.now()
    if (blocked) return
    if (!failures) show('正在保存')
    if (!running) schedule(Math.min(SAVE_AFTER, Math.max(0, since + SAVE_AT_LEAST - Date.now())))
  }

  async function send(extra = {}) {
    const at = version
    since = 0
    const result = await api('PUT', path, { base, ...collect(), ...extra })
    base = result.updated_at
    stored = at
    failures = 0
    saved(result)
  }
  /** 同一时间只有一次保存在进行。失败时抛出错误，并在后台重试 */
  function save(extra) {
    clearTimeout(timer)
    running ??= send(extra)
      .then(
        () => show(dirty() ? '正在保存' : '已保存'),
        (err) => {
          if (err.code === 'CHANGED') {
            blocked = true
            $('#changed-title').textContent = err.message
            show('在别处改过，没有保存', true)
            if (!$('#changed').open) $('#changed').showModal()
          } else {
            show(`没有保存：${err.message}`, true)
            schedule(Math.min(30_000, 1500 * 2 ** failures++))
          }
          throw err
        },
      )
      .finally(() => {
        running = undefined
        if (dirty() && !blocked && !failures) schedule(SAVE_AFTER)
      })
    return running
  }
  async function settle() {
    while (running || dirty()) {
      if (blocked) {
        $('#changed').open || $('#changed').showModal()
        throw new Error('这篇文档在别处改过，先选择保留哪一份')
      }
      await (running ?? save())
    }
  }

  $('#changed').addEventListener('click', async (e) => {
    const choice = e.target.closest('[data-resolve]')?.dataset.resolve
    if (!choice) return
    $('#changed').close()
    if (choice === 'load') {
      stored = version
      return reloadPage()
    }
    blocked = false
    await save({ force: true }).catch(() => {})
  }, { signal })
  // 只能通过上面两个选项关闭
  $('#changed').addEventListener('cancel', (e) => e.preventDefault(), { signal })

  document.addEventListener('visibilitychange', () => document.hidden && dirty() && !blocked && save().catch(() => {}), { signal })
  addEventListener('beforeunload', (e) => {
    if (!dirty()) return
    const body = JSON.stringify({ base, ...collect() })
    if (!running && !blocked && new Blob([body]).size < KEEPALIVE_BYTES) {
      fetch(`/api/v1${path}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body, keepalive: true })
      stored = version
    } else e.preventDefault()
  }, { signal })
  // 点本站的链接（切换文档、下载）时，存好再走
  document.addEventListener('click', async (e) => {
    const link = e.target.closest?.('a[href]')
    if (!link || !dirty() || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || link.target === '_blank' || link.closest('.ed') || link.origin !== location.origin || link.getAttribute('href').startsWith('#')) return
    e.preventDefault()
    try {
      await settle()
      location.href = link.href
    } catch {}
  }, { signal, capture: true })
  addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      dirty() ? save().catch(() => {}) : show('已保存')
    }
  }, { signal })

  return {
    change, settle, show, signal,
    /** 编辑结束：存好，并清理不再用到的文件 */
    async finish() {
      await settle()
      if (edited) await send({ done: true })
    },
    /** 不再保存还没存的修改 */
    discard() {
      clearTimeout(timer)
      stored = version
    },
    close() {
      clearTimeout(timer)
      events.abort()
      show('')
    },
  }
}

/** 只能聊天的 AI 会输出一整篇 HTML。粘贴进来时用它作为这篇文档的内容，而不是贴成一堆源码。返回是不是这种情况 */
function importPage(id, text, blank, saver) {
  const html = text.trim().replace(/^```\w*\s*|\s*```$/g, '')
  if (!/^(?:<!--[\s\S]*?-->\s*)?(?:<!doctype html|<html[\s>])/i.test(html)) return false
  if (!blank && !confirm('粘贴的是一整篇网页，要用它替换现在的内容吗？')) return true
  api('PUT', `/documents/${id}`, { html }).then(
    () => {
      saver.discard()
      history.replaceState(null, '', location.pathname)
      location.reload()
    },
    (err) => toast([err.message, err.hint].filter(Boolean).join('。'), 6000),
  )
  return true
}

export async function startEditing({ id, mode }) {
  const data = await api('GET', `/documents/${id}/content`)
  if (data.mode !== mode) {
    location.reload()
    return new Promise(() => {})
  }
  const editor = await (mode === 'free' ? editFree : editDoc)(id, data)
  document.body.classList.add('is-editing')
  if (data.recent) toast(`${data.recent} 几分钟内改过这篇文档，可能还在编辑。同时修改时，会让你选择保留哪一份`, 7000)
  return {
    settle: editor.saver.settle,
    async stop() {
      await editor.saver.finish()
      await editor.close()
      editor.saver.close()
      document.body.classList.remove('is-editing')
    },
  }
}

const rename = (title) => {
  const name = title.trim() || '未命名文档'
  document.title = name
  $('#reader-title').textContent = name
  const current = $('#rail-list [aria-current]')
  if (current) current.lastChild.textContent = name
}

// ───────────────────────── 飞书文档 ─────────────────────────

/** 阅读和编辑时正文的顶层元素基本一一对应，按「第几个、离顶部多远」保持滚动位置 */
const rowsOf = (article) => {
  const all = [...($('.ed', article) ?? article).children].filter((el) => el.getClientRects().length)
  return all.slice(Math.max(0, all.findIndex((el) => el.matches('.article-header'))))
}
function rememberPlace(article) {
  if (scrollY < 40) return () => scrollTo({ top: 0, behavior: 'instant' })
  const rows = rowsOf(article)
  const at = rows.findIndex((el) => el.getBoundingClientRect().bottom > 90)
  const top = rows[at]?.getBoundingClientRect().top
  return (next) => {
    const row = rowsOf(next)[at]
    if (row) scrollBy({ top: row.getBoundingClientRect().top - top, behavior: 'instant' })
  }
}

async function editDoc(id, data) {
  const { openDocument } = await import('./editor-doc.js')
  const article = $('.article')
  const main = $('.reader-article')
  let toc = data.toc_html
  let doc

  const saver = createSaver({
    id, base: data.updated_at,
    collect: () => doc.collect(),
    saved(result) {
      doc.update(result)
      doc.setMeta(result.byline)
      if (result.toc_html !== toc) {
        toc = result.toc_html
        $('.toc')?.remove()
        main.insertAdjacentHTML('afterend', toc)
        document.dispatchEvent(new Event('article:change'))
      }
      document.dispatchEvent(new CustomEvent('doc:saved', { detail: result }))
    },
  })

  const restore = rememberPlace(article)
  const next = article.cloneNode(false)
  next.classList.add('is-editing')
  const cover = $(':scope > .doc-cover', article)
  if (cover) next.append(cover.cloneNode())
  const mount = document.createElement('div')
  next.append(mount)
  article.replaceWith(next)
  try {
    doc = await openDocument({ id, mount, data, meta: data.byline, saver, onTitle: rename, onPage: (text, blank) => importPage(id, text, blank, saver) })
  } catch (err) {
    next.replaceWith(article)
    saver.close()
    throw err
  }
  restore(next)
  document.dispatchEvent(new Event('article:change'))
  if (!data.content.content[0].content) doc.focusTitle()

  return {
    saver,
    async close() {
      const page = new DOMParser().parseFromString(await (await fetch(location.pathname)).text(), 'text/html')
      // 编辑时可能加了公式或流程图，补上显示它们需要的文件
      for (const el of page.head.querySelectorAll('link[rel="stylesheet"], script[src]')) {
        const name = el.src ? 'src' : 'href'
        if (document.head.querySelector(`[${name}="${el.getAttribute(name)}"]`)) continue
        if (name === 'href') document.head.append(el)
        else await loadScript(el.getAttribute('src'))
      }
      const back = rememberPlace(next)
      doc.destroy()
      // 右边的评论卡片留着不动
      for (const part of ['.toc', '.reader-article']) {
        const [old, fresh] = [$(part), page.querySelector(part)]
        if (old && fresh) old.replaceWith(fresh)
        else if (fresh) $('.reader-article').after(fresh)
        else old?.remove()
      }
      back($('.article'))
      document.dispatchEvent(new Event('article:change'))
    },
  }
}

const loadScript = (src) =>
  new Promise((done, fail) => document.head.append(Object.assign(document.createElement('script'), { src, onload: done, onerror: () => fail(new Error('没能加载显示图表的脚本，请刷新页面')) })))

// ───────────────────────── 自由排版 ─────────────────────────

/** 换成另一个地址的框架。等新的加载好再撤掉旧的，不会闪白 */
function swapFrame(src) {
  const old = $('.free-frame')
  const next = old.cloneNode()
  next.src = src
  next.classList.add('is-loading')
  return new Promise((done) => {
    next.addEventListener('load', () => {
      next.contentWindow.postMessage({ scrollTo: Number(old.dataset.scrolled ?? 0) }, '*')
      next.classList.remove('is-loading')
      old.remove()
      done(next)
    }, { once: true })
    old.after(next)
  })
}

async function editFree(id, data) {
  const title = $('#reader-title')
  const changes = {}
  let name
  const saver = createSaver({
    id, base: data.updated_at,
    collect: () => ({ html: data.html, changes, ...(name === undefined ? {} : { title: name }) }),
    saved(result) {
      if (document.activeElement !== title) rename(result.title)
      $('#bar-people').innerHTML = result.avatars
      document.dispatchEvent(new CustomEvent('doc:saved', { detail: result }))
    },
  })
  const frame = await swapFrame(`/d/${id}/raw?edit=1`)
  addEventListener('message', ({ source, data: message }) => {
    if (source !== frame.contentWindow || !message?.edit) return
    if (message.edit === 'save') return saver.settle().catch(() => {})
    if (message.edit.page) return void importPage(id, message.edit.page, data.title === '未命名文档' && !Object.keys(changes).length, saver)
    changes[message.edit.region] = message.edit.parts
    saver.change()
  }, { signal: saver.signal })

  title.contentEditable = 'plaintext-only'
  title.title = '点击修改网页标题'
  title.addEventListener('input', () => {
    name = title.textContent
    saver.change()
  }, { signal: saver.signal })
  title.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      title.blur()
    }
  }, { signal: saver.signal })

  return {
    saver,
    async close() {
      title.removeAttribute('contenteditable')
      title.removeAttribute('title')
      await swapFrame(`/d/${id}/raw?review`)
    },
  }
}
