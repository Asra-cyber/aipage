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

  const links = new Map(
    [...document.querySelectorAll('.toc a')].map((a) => [decodeURIComponent(a.hash.slice(1)), a]),
  )
  const heads = [...links.keys()].map((id) => document.getElementById(id)).filter(Boolean)
  if (heads.length) {
    let current
    const update = () => {
      let head = heads[0]
      for (const h of heads) if (h.getBoundingClientRect().top < 120) head = h
      if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) head = heads.at(-1)
      if (head === current) return
      links.get(current?.id)?.removeAttribute('aria-current')
      current = head
      const link = links.get(head.id)
      link.setAttribute('aria-current', 'true')
      const nav = link.closest('.toc')
      const offset = link.offsetTop - nav.offsetTop
      if (offset < nav.scrollTop || offset > nav.scrollTop + nav.clientHeight - 40) nav.scrollTop = offset - nav.clientHeight / 2
    }
    addEventListener('scroll', update, { passive: true })
    update()
  }

  // 跳转到折叠内容里的锚点时，先把它展开
  const reveal = () => {
    const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)))
    if (!target) return
    let opened = false
    for (let d = target.closest('details'); d; d = d.parentElement.closest('details')) if (!d.open) opened = d.open = true
    if (opened) target.scrollIntoView()
  }
  addEventListener('hashchange', reveal)
  reveal()
  addEventListener('beforeprint', () => document.querySelectorAll('.article details').forEach((d) => (d.open = true)))

  if (window.mermaid) {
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
    window.mermaid.run({ querySelector: 'pre.mermaid', suppressErrors: true })
  }
})()
