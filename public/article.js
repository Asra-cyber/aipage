// 文章内的交互：复制代码、看大图、目录高亮、Mermaid。在线浏览与离线导出共用，
// 以普通脚本加载，这样离线网页用 file:// 打开也能运行。
(() => {
  // 与 app.js 里的相同。导出的网页只带这个文件，所以各放一份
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

  /** 复制不了时选中文字，按一下快捷键就能复制 */
  function selectText(element) {
    getSelection().selectAllChildren(element)
    return /Mac|iP/.test(navigator.platform) ? '按 ⌘C 复制' : '按 Ctrl+C 复制'
  }

  document.addEventListener('click', async (e) => {
    const copy = e.target.closest('.code [data-copy]')
    if (copy) {
      const code = copy.closest('.code').querySelector('code')
      copy.textContent = (await copyText(code.textContent)) ? '已复制' : selectText(code)
      setTimeout(() => (copy.textContent = '复制'), 2400)
      return
    }
    const image = e.target.closest('img[data-zoom]')
    if (image) openLightbox(image)
  })

  function openLightbox(source) {
    const dialog = document.createElement('dialog')
    dialog.className = 'lightbox'
    dialog.setAttribute('aria-label', '查看大图')
    const stage = document.createElement('div')
    stage.className = 'lightbox-stage'
    const img = new Image()
    img.src = source.currentSrc || source.src
    img.alt = source.alt
    const close = document.createElement('button')
    close.type = 'button'
    close.textContent = '关闭'
    stage.append(img)
    dialog.append(stage, close)
    document.body.append(dialog)
    dialog.addEventListener('close', () => dialog.remove())
    dialog.addEventListener('click', (e) => {
      if (e.target !== img) return dialog.close()
      // 点击图片在「适应屏幕」与「原始大小」之间切换，并停在点击的位置
      const box = img.getBoundingClientRect()
      const x = (e.clientX - box.left) / box.width
      const y = (e.clientY - box.top) / box.height
      if (dialog.classList.toggle('is-full')) {
        dialog.scrollTo(img.offsetWidth * x - innerWidth / 2, img.offsetHeight * y - innerHeight / 2)
      }
    })
    dialog.showModal()
  }

  // ── 收起一节：隐藏标题后面的内容，直到下一个同级或更高的标题 ──
  const levelOf = (el) => Number((el.matches('details') ? el.querySelector(':scope > summary > .hd') : el)?.className.match?.(/\bhd-(\d)/)?.[1] ?? 0)
  function layoutFolds(parent) {
    let folded = 0
    for (const el of parent.children) {
      const level = levelOf(el)
      if (level && level <= folded) folded = 0
      el.classList.toggle('in-fold', folded > 0)
      if (!folded && level && el.classList.contains('is-folded')) folded = level
    }
  }
  function setFold(hd, fold) {
    hd.classList.toggle('is-folded', fold)
    hd.querySelector('.hd-fold').setAttribute('aria-expanded', String(!fold))
    layoutFolds(hd.parentElement)
  }
  function addFolds() {
    for (const hd of document.querySelectorAll('.article > .hd, .article:not(.is-editing) .nest > .hd')) {
      const next = hd.nextElementSibling
      if (!next || next.matches('.pager') || (levelOf(next) && levelOf(next) <= levelOf(hd)) || hd.querySelector('.hd-fold')) continue
      const button = Object.assign(document.createElement('button'), { type: 'button', className: 'hd-fold', title: '收起或展开这一节' })
      button.setAttribute('aria-expanded', 'true')
      button.setAttribute('aria-label', `收起或展开：${hd.textContent}`)
      button.addEventListener('click', () => setFold(hd, !hd.classList.contains('is-folded')))
      hd.prepend(button)
    }
  }

  /** 目标在收起的内容里时，先逐层展开。返回有没有展开过 */
  function reveal(target) {
    let opened = false
    for (let el = target; el && !el.matches('.article'); el = el.parentElement) {
      if (el.matches('details') && !el.open && el !== target) opened = el.open = true
      while (el.classList.contains('in-fold')) {
        let hd = el.previousElementSibling
        while (!hd.classList.contains('is-folded') || hd.classList.contains('in-fold')) hd = hd.previousElementSibling
        setFold(hd, false)
        opened = true
      }
    }
    return opened
  }
  const targetOf = (hash) => hash && document.getElementById(decodeURIComponent(hash.slice(1)))
  const revealHash = () => {
    const target = targetOf(location.hash)
    if (target && reveal(target)) target.scrollIntoView()
  }
  addEventListener('hashchange', revealHash)
  document.addEventListener('aipage-reveal', (e) => reveal(e.target))
  // 地址没有变时不会触发 hashchange，例如收起后再点同一条目录
  document.addEventListener('click', (e) => {
    if (e.target.closest('a[href^="#"]')?.hash === location.hash) revealHash()
  })
  addEventListener('beforeprint', () => {
    for (const d of document.querySelectorAll('.article details')) d.open = true
    for (const hd of document.querySelectorAll('.is-folded')) setFold(hd, false)
  })

  // ── 目录 ──
  /** 编辑时目录会换成新的，signal 用来去掉旧目录的监听 */
  function setupToc(signal) {
    const toc = document.querySelector('.toc')
    if (!toc) return
    const list = toc.querySelector('.toc-list')
    const toggle = toc.querySelector('.toc-toggle')
    const links = [...toc.querySelectorAll('a')]
    const branches = [...toc.querySelectorAll('.toc-fold')]
    /** 用户自己展开或收起过的章节，不再自动变化 */
    const chosen = new Map()
    let current

    /** 放得下就全部展开，放不下只展开正在读的那一章 */
    function layoutBranches() {
      const roomy = links.length * 31 < innerHeight - 170
      for (const button of branches) button.setAttribute('aria-expanded', String(chosen.get(button) ?? (roomy || button.parentElement.contains(current))))
    }
    function follow() {
      // 收起的内容没有位置，跳过
      const shown = links.map((a) => [a, targetOf(a.hash)]).filter(([, h]) => h?.getClientRects().length)
      let link = shown[0]?.[0]
      for (const [a, h] of shown) if (h.getBoundingClientRect().top < 120) link = a
      if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) link = shown.at(-1)?.[0]
      if (!link || link === current) return
      current?.removeAttribute('aria-current')
      current = link
      link.setAttribute('aria-current', 'true')
      layoutBranches()
      const [box, at] = [list.getBoundingClientRect(), link.getBoundingClientRect()]
      if (at.top < box.top || at.bottom > box.bottom - 40) list.scrollTop += at.top - box.top - box.height / 2
    }
    for (const button of branches) {
      button.addEventListener('click', () => {
        chosen.set(button, button.getAttribute('aria-expanded') !== 'true')
        layoutBranches()
      }, { signal })
    }

    // 正文左边放不下时总是收起，移上去临时展开；放得下时听用户的
    let choice = document.cookie.match(/(?:^|; )toc=(open|closed)/)?.[1]
    function layoutToc() {
      const room = getComputedStyle(toc.parentElement).getPropertyValue('--toc-room').trim() === '1'
      const mini = !room || choice === 'closed'
      toc.classList.toggle('is-mini', mini)
      toggle.hidden = !room
      const label = mini ? '固定目录' : '收起目录'
      toggle.title = label
      toggle.setAttribute('aria-label', label)
    }
    toggle.addEventListener('click', () => {
      choice = toc.classList.contains('is-mini') ? 'open' : 'closed'
      document.cookie = `toc=${choice}; path=/; max-age=31536000; samesite=lax`
      toggle.blur()
      toc.classList.remove('is-peek')
      layoutToc()
    }, { signal })
    // 收起时鼠标移上去临时展开。用类而不是 :hover，点收起后才不会因为鼠标还在上面又弹出来
    toc.addEventListener('mouseenter', () => toc.classList.add('is-peek'), { signal })
    toc.addEventListener('mouseleave', () => toc.classList.remove('is-peek'), { signal })
    toc.addEventListener('focusin', (e) => e.target.matches(':focus-visible') && toc.classList.add('is-peek'), { signal })
    toc.addEventListener('focusout', (e) => toc.contains(e.relatedTarget) || toc.classList.remove('is-peek'), { signal })
    const observer = new ResizeObserver(layoutToc)
    observer.observe(toc.parentElement)
    signal.addEventListener('abort', () => observer.disconnect())
    layoutToc()
    // 评论卡片展开或收起后，左边放不放得下会变
    document.addEventListener('layout:change', layoutToc, { signal })
    addEventListener('scroll', follow, { passive: true, signal })
    addEventListener('resize', layoutBranches, { signal })
    layoutBranches()
    follow()
  }

  // ── Mermaid ──
  function startMermaid() {
    const dark = getComputedStyle(document.documentElement).colorScheme.includes('dark')
      && (document.documentElement.dataset.theme === 'dark' || matchMedia('(prefers-color-scheme: dark)').matches)
    // 图的颜色取自当前配色。变量写成 light-dark()，借一个元素换算成实际颜色
    const probe = document.body.appendChild(document.createElement('i'))
    const color = (name) => {
      probe.style.color = `var(--${name})`
      const [r, g, b] = getComputedStyle(probe).color.match(/[\d.]+/g).map(Number)
      return `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`
    }
    const colors = {
      ink: color('ink'), line: color('ink-3'), grid: color('edge-7'), back: color('paper'), group: color('fill'), node: color('d-node'), border: color('d-node-edge'),
      decision: color('d-decision'), edge: color('d-decision-edge'),
    }
    const branches = [5, 2, 4, 6, 3, 1].map((n) => [color(`tint-${n}`), color(`label-${n}`)])
    const slices = [5, 2, 4, 6, 3, 1].map((n) => color(`tone-${n}`))
    // 流程图的节点已按形状分好类
    const shapes = ['node', 'decision', 'terminal'].map((kind) => {
      const [fill, stroke, ink] = [`d-${kind}`, `d-${kind}-edge`, `d-${kind}-ink`].map(color)
      return `.c${kind} :is(rect, polygon, circle, path, ellipse) { fill: ${fill} !important; stroke: ${stroke} !important; } .c${kind} .nodeLabel, .c${kind} .nodeLabel p, .c${kind} text { color: ${ink} !important; fill: ${ink} !important; }`
    }).join(' ')
    const root = [color('button'), color('on-button')]
    probe.remove()
    window.mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', theme: 'base',
      themeVariables: {
        darkMode: dark, useGradient: false, dropShadow: 'none', background: colors.back, fontFamily: getComputedStyle(document.body).fontFamily, fontSize: '15px',
        primaryColor: colors.node, primaryBorderColor: colors.border, primaryTextColor: colors.ink, secondaryColor: colors.group, tertiaryColor: colors.group,
        lineColor: colors.line, textColor: colors.ink, edgeLabelBackground: colors.back, clusterBkg: colors.group, clusterBorder: colors.line,
        actorBkg: colors.node, actorBorder: colors.border, actorTextColor: colors.ink, actorLineColor: colors.grid, signalColor: colors.line, signalTextColor: colors.ink, labelBoxBkgColor: colors.group,
        ...Object.fromEntries(branches.flatMap(([fill, ink], i) => [[`cScale${i}`, fill], [`cScaleLabel${i}`, ink]])),
        ...Object.fromEntries(slices.map((fill, i) => [`pie${i + 1}`, fill])), pieStrokeColor: colors.back, pieStrokeWidth: '2px', pieOuterStrokeWidth: '0px', pieOpacity: '1', pieSectionTextColor: colors.ink, pieLegendTextColor: colors.ink,
        altSectionBkgColor: colors.back, sectionBkgColor2: colors.group,
        noteBkgColor: colors.decision, noteBorderColor: colors.edge, noteTextColor: colors.ink, taskBkgColor: colors.node, taskBorderColor: colors.border, taskTextColor: colors.ink, taskTextOutsideColor: colors.ink, sectionBkgColor: colors.group, gridColor: colors.grid,
      },
      gantt: { axisFormat: '%m-%d' },
      themeCSS: `.node * { filter: none !important; } .marker { fill: ${colors.line}; stroke: ${colors.line}; } .grid .tick line { stroke: ${colors.grid}; opacity: 0.6; } [class*="section-"] line { stroke: none; } .section-root :is(circle, rect, path) { fill: ${root[0]} !important; } .section-root text, .section-root span { fill: ${root[1]} !important; color: ${root[1]} !important; } ${shapes}`,
    })
  }
  let started = false
  /** 画出还没有画过的图。编辑时改了图表也用它 */
  async function drawDiagrams(root = document) {
    const nodes = [...root.querySelectorAll('pre.mermaid:not([data-processed])')]
    if (!window.mermaid || !nodes.length) return
    if (!started) startMermaid()
    started = true
    await window.mermaid.run({ nodes, suppressErrors: true })
  }
  window.drawDiagrams = drawDiagrams

  let current
  function setup() {
    current?.abort()
    current = new AbortController()
    addFolds()
    setupToc(current.signal)
    drawDiagrams()
  }
  setup()
  revealHash()
  // 在阅读和编辑之间切换后，正文和目录都是新的
  document.addEventListener('article:change', setup)
})()
