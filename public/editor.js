// 源码编辑：边写边预览，标出问题所在的行。api、$、$$ 等来自先加载的 app.js
{
  const main = $('.editor-main')
  const source = $('#source')
  const lines = $('#lines')
  const problems = $('#problems')
  const preview = $('#preview')
  const state = $('#editor-state')
  const { id } = main.dataset
  let saved = source.value
  let scrolled = 0

  const count = () => source.value.split('\n').length
  function number(marks = new Map()) {
    lines.replaceChildren(
      ...Array.from({ length: count() }, (_, i) => {
        const span = document.createElement('span')
        span.textContent = i + 1
        if (marks.has(i + 1)) span.className = marks.get(i + 1)
        return span
      }),
    )
    lines.scrollTop = source.scrollTop
  }
  const paint = $('#paint')
  const follow = () => {
    lines.scrollTop = source.scrollTop
    paint.style.translate = `${-source.scrollLeft}px ${-source.scrollTop}px`
  }
  source.addEventListener('scroll', follow, { passive: true })

  /** 着色后的文字垫在透明的输入框下面。内容特别长时不着色，保证输入流畅 */
  const TAG = /(&lt;!--[\s\S]*?--&gt;)|(&lt;\/?[\w-]+)((?:\s+[\w:@-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'&]+))?)*)(\s*\/?&gt;)/g
  const ATTR = /([\w:@-]+)(\s*=\s*)?("[^"]*"|'[^']*'|[^\s"'&]+)?/g
  function color() {
    const plain = source.value.length > 300_000
    source.classList.toggle('is-plain', plain)
    const text = plain ? '' : source.value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    paint.innerHTML = text.replace(TAG, (_, note, open, attrs, close) =>
      note
        ? `<span class="t-note">${note}</span>`
        : `<span class="t-tag">${open}</span>${attrs.replace(ATTR, (_, name, eq = '', value = '') => `<span class="t-attr">${name}</span>${eq}${value && `<span class="t-text">${value}</span>`}`)}<span class="t-tag">${close}</span>`,
    )
    follow()
  }

  function goto(line) {
    const at = source.value.split('\n').slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0)
    const end = source.value.indexOf('\n', at)
    selectTab('source')
    source.focus()
    source.setSelectionRange(at, end < 0 ? source.value.length : end)
    source.scrollTop = (line - 6) * Number.parseFloat(getComputedStyle(source).lineHeight)
  }

  function report(result) {
    const marks = new Map()
    const items = [
      ...result.missing.map((ref) => ({ level: 'error', message: `文件还没有上传：${ref}`, hint: '点「插入文件」，选择同名文件', lines: [] })),
      ...result.problems,
    ]
    for (const p of items) for (const line of p.lines) if (marks.get(line) !== 'error') marks.set(line, p.level)
    problems.replaceChildren(
      ...items.map((p) => {
        const row = document.createElement('div')
        row.className = `problem is-${p.level}`
        for (const line of p.lines.slice(0, 6)) {
          const button = Object.assign(document.createElement('button'), { type: 'button', textContent: `第 ${line} 行` })
          button.addEventListener('click', () => goto(line))
          row.append(button)
        }
        row.append(Object.assign(document.createElement('span'), { textContent: p.message + (p.hint ? `。${p.hint}` : '') }))
        return row
      }),
    )
    number(marks)
  }

  const mark = (text, bad = false) => {
    state.textContent = text
    state.classList.toggle('is-bad', bad)
  }
  const dirty = () => source.value !== saved

  // 预览重新加载后回到原来的位置
  addEventListener('message', (e) => {
    if (e.source === preview.contentWindow && typeof e.data?.scrolled === 'number') scrolled = e.data.scrolled
  })
  preview.addEventListener('load', () => {
    const inner = main.dataset.mode === 'free' ? null : preview.contentWindow
    if (!inner) return preview.contentWindow.postMessage({ scrollTo: scrolled }, '*')
    inner.scrollTo(0, scrolled)
    inner.addEventListener('scroll', () => (scrolled = inner.scrollY), { passive: true })
  })

  let timer
  let running = false
  async function refresh() {
    if (running) return schedule()
    running = true
    try {
      const result = await api('PUT', `/documents/${id}/draft`, { html: source.value })
      $('#editor-title').textContent = result.title
      report(result)
      if (result.mode !== main.dataset.mode) {
        // 源码里改了模式，预览框的隔离方式不同，保存后重新打开
        mark('写作方式已改变，保存后生效', true)
      } else preview.src = `/d/${id}/raw?draft=${Date.now()}`
    } catch (err) {
      mark(err.message, true)
    } finally {
      running = false
    }
  }
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(refresh, 500)
  }

  source.addEventListener('input', () => {
    color()
    if (lines.childElementCount !== count()) number()
    mark(dirty() ? '未保存' : '')
    schedule()
  })

  async function save() {
    const html = source.value
    mark('正在保存…')
    try {
      const result = await api('PUT', `/documents/${id}`, { html })
      saved = html
      mark(dirty() ? '未保存' : '已保存')
      if (result.mode !== main.dataset.mode) location.reload()
    } catch (err) {
      mark(err.message, true)
    }
  }
  $('#save').addEventListener('click', save)
  addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      save()
    }
  })
  addEventListener('beforeunload', (e) => dirty() && e.preventDefault())

  // Tab 缩进；按 Esc 后可以用 Tab 离开输入框
  let trap = true
  source.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') trap = false
    if (e.key !== 'Tab' || !trap || e.shiftKey) return
    e.preventDefault()
    document.execCommand('insertText', false, '  ')
  })
  source.addEventListener('focus', () => (trap = true))

  // ── 图片和附件 ──
  async function insert(files) {
    for (const file of files) {
      const name = file.name || `图片-${Date.now()}.png`
      const missing = [...problems.querySelectorAll('.problem span')].map((s) => s.textContent.match(/^文件还没有上传：(.*?)。/)?.[1]).find((ref) => ref?.split('/').pop() === name)
      const ref = missing ?? `./files/${name}`
      mark(`正在上传 ${name}`)
      try {
        await api('PUT', `/documents/${id}/files?ref=${encodeURIComponent(ref)}`, file)
        if (!missing) {
          const isImage = file.type.startsWith('image/')
          source.focus()
          document.execCommand('insertText', false, isImage ? `<img src="${ref}">` : `<file src="${ref}"></file>`)
        }
        mark('未保存')
        await refresh()
      } catch (err) {
        mark(err.message, true)
      }
    }
  }
  $('#insert-file').addEventListener('change', (e) => {
    insert([...e.target.files])
    e.target.value = ''
  })
  const pick = (e, files) => {
    if (!files?.length) return
    e.preventDefault()
    insert([...files])
  }
  source.addEventListener('paste', (e) => pick(e, e.clipboardData.files))
  source.addEventListener('drop', (e) => pick(e, e.dataTransfer.files))

  // ── 风格和配色 ──
  $('#look')?.addEventListener('change', (e) => {
    const { name } = e.target
    const tag = e.target.value ? `<meta name="${name}" content="${e.target.value}">` : ''
    const html = source.value
    const existing = new RegExp(`<meta\\s+name="${name}"[^>]*>\\n?`, 'i')
    source.value = existing.test(html) ? html.replace(existing, tag && `${tag}\n`) : html.replace(/<title/i, `${tag}\n<title`)
    source.dispatchEvent(new Event('input'))
  })

  // ── 窄屏切换 ──
  function selectTab(name) {
    main.dataset.tab = name
    for (const tab of $$('[data-tab]', $('.editor-tabs'))) tab.setAttribute('aria-selected', String(tab.dataset.tab === name))
  }
  for (const tab of $$('.editor-tabs [data-tab]')) tab.addEventListener('click', () => selectTab(tab.dataset.tab))

  number()
  color()
  refresh()
}
