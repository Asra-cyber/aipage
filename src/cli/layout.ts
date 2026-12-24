/** 在浏览器里运行的脚本。写成文字，因为它要送进网页执行 */

/** 滚动一遍，让延迟加载的图片和滚动后才出现的内容都显示出来，并等流程图画完 */
export const SETTLE = String.raw`(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  for (const img of document.images) img.loading = 'eager'
  for (let y = 0; y < document.documentElement.scrollHeight && y < 60000; y += innerHeight * 0.8) { scrollTo(0, y); await sleep(30) }
  scrollTo(0, 0)
  await Promise.race([Promise.all([...document.images].map((i) => i.decode().catch(() => {}))), sleep(5000)])
  await document.fonts.ready
  for (let i = 0; i < 20 && document.querySelector('pre.mermaid:not([data-processed])'); i++) await sleep(150)
  await sleep(250)
})()`

/** 检查排版，返回 { height, problems, cuts }。cuts 是适合切开长图的位置 */
export const INSPECT = String.raw`(() => {
  const problems = []
  const lineOf = (el) => Number(el?.closest?.('[data-source-line]')?.dataset.sourceLine ?? 0)
  const words = (text) => text.replace(/\s+/g, ' ').trim()
  const quote = (text) => { const t = words(text); return '「' + (t.length > 24 ? t.slice(0, 24) + '…' : t) + '」' }
  const add = (message, hint, line) => {
    const same = problems.find((p) => p.message === message)
    if (same) { if (line && !same.lines.includes(line)) same.lines.push(line) }
    else problems.push({ level: 'warning', message, hint, lines: line ? [line] : [] })
  }
  // 折叠起来的内容不算
  const visible = (el) => { const s = getComputedStyle(el); return (el.checkVisibility?.() ?? true) && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05 && el.getClientRects().length > 0 }
  const width = document.documentElement.clientWidth
  const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join('')
  const area = (r) => Math.max(0, r.width) * Math.max(0, r.height)
  const meet = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))

  // ── 图：文字太小、互相重叠、超出边界 ──
  const checkDrawing = (svg, line, frame) => {
    const labels = [...svg.querySelectorAll('text, foreignObject')].filter((t) => words(t.textContent) && visible(t))
    const small = []
    const items = []
    for (const t of labels) {
      const box = t.getBoundingClientRect()
      const target = t.matches('text') ? t : (t.querySelector('p, span, div') ?? t)
      const matrix = t.getScreenCTM?.()
      const scale = matrix ? Math.hypot(matrix.a, matrix.b) : 1
      const size = parseFloat(getComputedStyle(target).fontSize) * scale
      if (size < 9.5) small.push([size, t.textContent])
      const room = t.matches('text') ? box : target.getBoundingClientRect()
      items.push({ text: t.textContent, box: room })
      if (room.left < frame.left - 3 || room.right > frame.right + 3 || room.top < frame.top - 3 || room.bottom > frame.bottom + 3) add('图里的文字超出边界：' + quote(t.textContent), '缩短文字，或把 viewBox 改大', line)
    }
    if (small.length) {
      const [size, text] = small.sort((a, b) => a[0] - b[0])[0]
      add('图里的字太小，显示出来约 ' + Math.max(1, Math.round(size)) + ' 像素：' + quote(text) + (small.length > 1 ? '等 ' + small.length + ' 处' : ''), '减少一行里的内容让图变窄，或把字号调大', line)
    }
    const near = items.sort((a, b) => a.box.top - b.box.top)
    for (let i = 0; i < near.length; i++) {
      for (let j = i + 1; j < near.length && near[j].box.top < near[i].box.bottom; j++) {
        if (meet(near[i].box, near[j].box) > 0.25 * Math.min(area(near[i].box), area(near[j].box))) add('图里的文字重叠：' + quote(near[i].text) + '和' + quote(near[j].text), '拉开间距，或缩短文字', line)
      }
    }
  }
  for (const svg of document.querySelectorAll('svg')) {
    if (svg.closest('.toc, button, a') || svg.parentElement.closest('svg') || !visible(svg)) continue
    const box = svg.getBoundingClientRect()
    if (box.width >= 80 && box.height >= 40) checkDrawing(svg, lineOf(svg), box)
  }
  // 以图片方式显示的 SVG，按显示的尺寸摊开再检查
  for (const img of document.images) {
    const line = lineOf(img)
    if (!visible(img)) continue
    if (img.complete && !img.naturalWidth) { add('图片没有显示出来' + (img.alt ? '：' + img.alt : ''), '检查地址和文件', line); continue }
    const source = img.src.match(/^data:image\/svg\+xml(;base64)?,(.*)$/s)
    if (!source) continue
    let code
    try { code = source[1] ? new TextDecoder().decode(Uint8Array.from(atob(source[2]), (c) => c.charCodeAt(0))) : decodeURIComponent(source[2]) } catch { continue }
    const svg = new DOMParser().parseFromString(code, 'image/svg+xml').documentElement
    if (svg.nodeName !== 'svg') continue
    const box = img.getBoundingClientRect()
    const holder = document.createElement('div')
    holder.style.cssText = 'position:absolute;left:0;top:0;opacity:0.99;pointer-events:none;width:' + box.width + 'px;height:' + box.height + 'px'
    if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', '0 0 ' + (parseFloat(svg.getAttribute('width')) || img.naturalWidth) + ' ' + (parseFloat(svg.getAttribute('height')) || img.naturalHeight))
    svg.setAttribute('width', box.width); svg.setAttribute('height', box.height)
    const shadow = holder.attachShadow({ mode: 'open' })
    shadow.append(document.importNode(svg, true))
    document.body.append(holder)
    checkDrawing(shadow.firstChild, line, shadow.firstChild.getBoundingClientRect())
    holder.remove()
  }
  // ── 流程图没画出来 ──
  for (const pre of document.querySelectorAll('pre.mermaid')) {
    const svg = pre.querySelector('svg')
    if (!svg || svg.getAttribute('aria-roledescription') === 'error') add('流程图没有画出来，语法可能有错', '检查节点文字里的括号、引号等特殊字符，必要时用双引号括起来', lineOf(pre))
  }

  // ── 文字 ──
  const leaves = []
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('svg, script, style, .toc, .katex, [aria-hidden="true"], template') || !words(own(el)) || !visible(el)) continue
    const style = getComputedStyle(el)
    const range = document.createRange()
    range.selectNodeContents(el)
    const full = range.getBoundingClientRect()
    if (!area(full)) continue
    // 字框比笔画高，大字号、紧行距时会互相压到，按笔画的高度算
    const spare = Math.max(0, (range.getClientRects()[0].height - parseFloat(style.fontSize) * 0.8) / 2)
    leaves.push({ el, box: { left: full.left, right: full.right, top: full.top + spare, bottom: full.bottom - spare, width: full.width, height: full.height - spare * 2 } })
    if (parseFloat(style.fontSize) < 10.5) add('字太小（' + Math.round(parseFloat(style.fontSize)) + ' 像素）：' + quote(own(el)), '正文不小于 14 像素，注释不小于 12 像素', lineOf(el))
    if (/hidden|clip/.test(style.overflowX + style.overflowY) && !el.closest('.table-scroll, pre')) {
      if (el.scrollWidth > el.clientWidth + 3 || (style.webkitLineClamp === 'none' && el.scrollHeight > el.clientHeight + 6)) add('文字显示不全：' + quote(own(el)), '放宽高度或宽度，或缩短文字', lineOf(el))
    }
  }
  // 单元格被挤得一行只剩几个字
  for (const cell of document.querySelectorAll('td, th')) {
    const text = words(cell.textContent)
    if (text.length < 8 || !visible(cell)) continue
    const range = document.createRange()
    range.selectNodeContents(cell)
    const rows = new Set([...range.getClientRects()].map((r) => Math.round(r.top / 6))).size
    if (rows >= 4 && text.length / rows < 4) add('表格有一列太窄，一行只有几个字：' + quote(text), '用 <col width> 加宽这一列，或减少列数', lineOf(cell))
  }
  // 重叠：两段文字占了同一块地方
  leaves.sort((a, b) => a.box.top - b.box.top)
  for (let i = 0; i < leaves.length && leaves.length < 4000; i++) {
    for (let j = i + 1; j < leaves.length && leaves[j].box.top < leaves[i].box.bottom; j++) {
      const [a, b] = [leaves[i], leaves[j]]
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue
      if (meet(a.box, b.box) > 0.35 * Math.min(area(a.box), area(b.box))) add('文字重叠：' + quote(own(a.el)) + '和' + quote(own(b.el)), '检查定位、负边距和固定高度', lineOf(b.el))
    }
  }

  const height = Math.ceil(Math.max(document.documentElement.scrollHeight, document.body.scrollHeight))
  // 长图从段落之间切开，不切断文字和图
  const solid = [...document.body.querySelectorAll('p, li, tr, h1, h2, h3, h4, h5, h6, img, svg, pre, .hd, figure, blockquote')].filter((el) => !el.closest('.toc') && visible(el)).map((el) => el.getBoundingClientRect()).filter((r) => r.height > 0 && r.height < 1100).map((r) => [Math.round(r.top + scrollY), Math.round(r.bottom + scrollY)])
  return { height, problems, solid }
})()`

/** 横向放不下的内容。桌面和手机宽度各查一次 */
export const OVERFLOW = String.raw`(() => {
  const width = document.documentElement.clientWidth
  const extra = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - width
  if (extra <= 2) return null
  let worst = null
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect()
    if (!r.width || r.right <= width + 2 || el.closest('svg')?.parentElement?.closest('svg')) continue
    let clipped = false
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(p).overflowX)) { clipped = true; break }
    if (!clipped && (!worst || r.right >= worst.right)) worst = { el, right: r.right }
  }
  const el = worst?.el
  return { extra: Math.round(extra), line: Number(el?.closest('[data-source-line]')?.dataset.sourceLine ?? 0), tag: el ? el.tagName.toLowerCase() : '' }
})()`

/** 把长页面切成几张：每张不超过 limit，尽量落在段落之间 */
export function slices(height: number, solid: [number, number][], limit: number): { top: number; height: number }[] {
  const out: { top: number; height: number }[] = []
  for (let top = 0; top < height; ) {
    let end = Math.min(height, top + limit)
    if (end < height) {
      // 往上退到没有内容跨过的位置；退得太多就直接切
      for (let y = end; y > top + limit * 0.55; y -= 2) {
        if (!solid.some(([a, b]) => a < y && b > y)) {
          end = y
          break
        }
      }
    }
    out.push({ top, height: end - top })
    top = end
  }
  return out
}
