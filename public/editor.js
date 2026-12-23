// 边写边预览，标出问题所在的行。飞书文档可以用 Markdown 编辑，HTML 始终是保存的原文。api、$、$$ 等来自先加载的 app.js
{
  const main = $('.editor-main')
  const source = $('#source')
  const lines = $('#lines')
  const md = $('#md')
  const mdTitle = $('#md-title')
  const isMd = () => main.dataset.view === 'md'
  const preview = $('#preview')
  const state = $('#editor-state')
  const { id } = main.dataset
  let saved = source.value
  /** 打开或切换到 Markdown 之后有没有改过。没改过就不重新生成 HTML，原文保持不变 */
  let touched = false
  let parts = md ? JSON.parse($('#md-parts').textContent) : []
  const edit = () => (md && touched ? { title: mdTitle.value, markdown: md.value, parts } : undefined)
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

  /** Markdown 的着色层只改颜色，不改粗细和字号，否则换行会和输入框对不上 */
  function colorMd() {
    const soft = (s) => `<span class="m-soft">${s}</span>`
    const mark = (s) => `<span class="m-mark">${s}</span>`
    const code = (s) => `<span class="m-code">${s}</span>`
    const INLINE = /(`+)(?:(?!\1).)+\1|\$(?![\s$])[^$]+?\$(?!\d)|(\*\*|~~|\*)(?=\S)|&lt;\/?[a-z][^\n]*?&gt;|(!?\[)([^\]\n]*)(\]\([^)\n]*\)(?:\{[^}\n]*\})?)/gi
    const inline = (s) => s.replace(INLINE, (all, tick, star, open, label, close) => (star ? soft(all) : open ? soft(open) + label + soft(close) : tick || all.startsWith('$') ? code(all) : soft(all)))
    let fence = ''
    const text = md.value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    $('#md-paint').innerHTML = `${text
      .split('\n')
      .map((line) => {
        const [, tick] = line.match(/^\s*(`{3,}|~{3,})/) ?? []
        if (fence || tick) {
          if (!fence) fence = tick
          else if (tick?.startsWith(fence)) fence = ''
          return code(line)
        }
        if (/^(:{3,}|\+{3,}\s*$|-{3,}\s*$|\{.*\}\s*$|\[\[图 \d+\]\]|\$\$)/.test(line)) return mark(line)
        if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) return soft(line)
        if (/^\s*\|/.test(line)) return inline(line).replace(/\|/g, soft('|'))
        const [, lead = '', rest = line] = line.match(/^(#{1,6} |\s*(?:&gt; ?)+|\s*(?:[-*+]|\d+[.)]) (?:\[[ x]\] )?)(.*)$/i) ?? []
        return (lead && mark(lead)) + inline(rest)
      })
      .join('\n')}\n`
  }

  /** 光标移到 Markdown 的某一行 */
  function gotoMd(line) {
    const rows = md.value.split('\n')
    const at = rows.slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0)
    selectTab('source')
    md.focus({ preventScroll: true })
    md.setSelectionRange(at, at + rows[line - 1].length)
    // 着色层的文字位置与输入框一致，借它算出这一行在哪里
    const walker = document.createTreeWalker($('#md-paint'), NodeFilter.SHOW_TEXT)
    let rest = at
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (rest <= node.length) {
        const range = document.createRange()
        range.setStart(node, rest)
        const box = $('#md-page')
        box.scrollTop += range.getBoundingClientRect().top - box.getBoundingClientRect().top - 120
        return
      }
      rest -= node.length
    }
  }

  function goto(line) {
    if (isMd()) return gotoMd(line)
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
    const box = $(isMd() ? '.editor-md .editor-problems' : '.editor-source .editor-problems')
    box.replaceChildren(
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
    if (!isMd()) number(marks)
  }

  const mark = (text, bad = false) => {
    state.textContent = text
    state.classList.toggle('is-bad', bad)
  }
  const dirty = () => touched || source.value !== saved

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
      const sent = edit()
      const result = await api('PUT', `/documents/${id}/draft`, { html: source.value, edit: sent })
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

  const changed = () => {
    touched = true
    mark('未保存')
    schedule()
  }
  md?.addEventListener('input', () => {
    colorMd()
    changed()
  })
  mdTitle?.addEventListener('input', changed)
  mdTitle?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return
    e.preventDefault()
    md.focus()
    md.setSelectionRange(0, 0)
  })
  $('#md-page')?.addEventListener('click', (e) => e.target.id === 'md-page' && md.focus())

  source.addEventListener('input', () => {
    color()
    if (lines.childElementCount !== count()) number()
    mark(dirty() ? '未保存' : '')
    schedule()
  })

  async function save() {
    const html = source.value
    const sent = edit()
    mark('正在保存…')
    try {
      const result = await api('PUT', `/documents/${id}`, { html, edit: sent })
      saved = result.html ?? html
      if (sent) {
        // 保存期间没有继续写，HTML 就和 Markdown 一致了
        if (source.value === html) source.value = saved
        touched = md.value !== sent.markdown || mdTitle.value !== sent.title
      }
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

  // ── Markdown 的工具栏和快捷键。用 insertText 写入，才能撤销 ──
  const type = (text) => document.execCommand('insertText', false, text)
  /** 光标所在的整行范围 */
  const rows = () => {
    const { value, selectionStart: a, selectionEnd: b } = md
    const from = value.lastIndexOf('\n', a - 1) + 1
    const to = value.indexOf('\n', b)
    return [from, to < 0 ? value.length : to]
  }
  const LEAD = /^(\s*)(#{1,6} |> |[-*+] \[[ x]\] |[-*+] |\d+[.)] )?/i
  function apply(rule) {
    md.focus()
    if (rule.startsWith('^')) {
      const lead = rule.slice(1)
      const [from, to] = rows()
      const lines = md.value.slice(from, to).split('\n')
      const on = lines.every((l) => l.match(LEAD)[2] === lead)
      const text = lines.map((l, i) => l.replace(LEAD, (_, space) => space + (on ? '' : lead.replace(/^1/, i + 1)))).join('\n')
      md.setSelectionRange(from, to)
      type(text)
      if (lines.length > 1) md.setSelectionRange(from, from + text.length)
      return
    }
    const { value, selectionStart: a, selectionEnd: b } = md
    const picked = value.slice(a, b)
    let [before, after = ''] = rule.split('|').length === 2 ? rule.split('|') : [rule]
    if (rule.startsWith('\n')) {
      // 整块内容前后各空一行
      before = (a === 0 || value.slice(0, a).endsWith('\n\n') ? '' : value[a - 1] === '\n' ? '\n' : '\n\n') + before.slice(1)
      if (b < value.length && value[b] !== '\n') after ? (after += '\n') : (before += '\n')
    } else if (picked && value.slice(a - before.length, a) === before && value.slice(b, b + after.length) === after) {
      // 已经加过，再点一次取消
      md.setSelectionRange(a - before.length, b + after.length)
      type(picked)
      return md.setSelectionRange(a - before.length, b - before.length)
    }
    type(before + picked + after)
    const at = a + before.length
    if (after) md.setSelectionRange(at, at + picked.length)
  }
  for (const button of $$('[data-md]')) {
    button.addEventListener('mousedown', (e) => e.preventDefault())
    button.addEventListener('click', () => apply(button.dataset.md))
  }
  md?.addEventListener('keydown', (e) => {
    if (e.isComposing) return
    const key = e.key.toLowerCase()
    const rule = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && { b: '**|**', i: '*|*', k: '[|](https://)' }[key]
    if (rule) {
      e.preventDefault()
      return apply(rule)
    }
    const { value, selectionStart: a, selectionEnd: b } = md
    const [from, to] = rows()
    const line = value.slice(from, a)
    const [lead, space, item] = line.match(/^(\s*)([-*+] \[[ x]\] |[-*+] |\d+[.)] |> )/i) ?? []
    if (key === 'enter' && !e.shiftKey && a === b && lead) {
      e.preventDefault()
      if (line === lead && a === to) {
        // 空的一项再按回车，结束列表
        md.setSelectionRange(from, a)
        return type(space ? space.slice(2) + item : '\n')
      }
      const next = item.replace(/\d+/, (n) => Number(n) + 1).replace(/\[x\]/i, '[ ]')
      return type(`\n${space}${next}`)
    }
    if (key === 'escape') trap = false
    if (key === 'tab' && trap) {
      e.preventDefault()
      const lines = value.slice(from, to).split('\n')
      if (!lead && lines.length === 1 && !e.shiftKey) return type('  ')
      const text = lines.map((l) => (e.shiftKey ? l.replace(/^ {1,2}/, '') : `  ${l}`)).join('\n')
      md.setSelectionRange(from, to)
      type(text)
      const moved = text.length - (to - from)
      lines.length > 1 ? md.setSelectionRange(from, from + text.length) : md.setSelectionRange(Math.max(from, a + moved), Math.max(from, a + moved))
    }
  })
  md?.addEventListener('focus', () => (trap = true))

  // ── 切换 Markdown 和 HTML ──
  for (const input of $$('[name="view"]')) {
    input.addEventListener('change', async () => {
      const view = input.value
      try {
        if (view === 'html' && touched) {
          const sent = edit()
          source.value = (await api('PUT', `/documents/${id}/draft`, { html: source.value, edit: sent })).html
        } else if (view === 'md') {
          const text = await api('POST', '/markdown', { html: source.value })
          parts = text.parts
          mdTitle.value = text.title
          md.value = text.markdown
        }
      } catch (err) {
        $(`[name="view"][value="${main.dataset.view}"]`).checked = true
        return mark(err.message, true)
      }
      touched = false
      main.dataset.view = view
      setCookie('editor', view)
      color()
      number()
      colorMd()
      mark(dirty() ? '未保存' : '')
      refresh()
    })
  }

  // ── 图片和附件 ──
  async function insert(files) {
    for (const file of files) {
      const name = file.name || `图片-${Date.now()}.png`
      const missing = [...$$('.problem span')].map((s) => s.textContent.match(/^文件还没有上传：(.*?)。/)?.[1]).find((ref) => ref?.split('/').pop() === name)
      const ref = missing ?? `./files/${name}`
      mark(`正在上传 ${name}`)
      try {
        await api('PUT', `/documents/${id}/files?ref=${encodeURIComponent(ref)}`, file)
        if (!missing) {
          const isImage = file.type.startsWith('image/')
          const tag = isMd() && isImage ? `![](${/[\s()]/.test(ref) ? `<${ref}>` : ref})` : isImage ? `<img src="${ref}">` : `<file src="${ref}"></file>`
          if (isMd()) apply(`\n${tag}\n`)
          else {
            source.focus()
            type(tag)
          }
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
  for (const box of [source, md].filter(Boolean)) {
    box.addEventListener('paste', (e) => pick(e, e.clipboardData.files))
    box.addEventListener('drop', (e) => pick(e, e.dataTransfer.files))
  }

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
  if (md) colorMd()
  refresh()
}
