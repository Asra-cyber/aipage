import { esc } from '../lib/html.ts'
import { type DataTable, readNumber } from './data.ts'

export const CHART_TYPES = { bar: '柱状图', hbar: '条形图', stacked: '堆叠柱状图', line: '折线图', pie: '环形图' } as const
export type ChartType = keyof typeof CHART_TYPES

export interface ChartOptions {
  type: ChartType
  title: string
  unit: string
  /** 分类所在的列，默认第一列 */
  x: string
  /** 数值所在的列，默认其余所有数字列 */
  y: string[]
  /** 一行一个数值的长表，用这一列区分系列 */
  series: string
  /** 突出显示的分类 */
  highlight: string
}

export type Report = (message: string, hint?: string, level?: 'error' | 'warning') => void

interface Series {
  name: string
  values: (number | null)[]
}

const WIDTH = 820
const MAX_SERIES = 6
/** 相邻的颜色分得最开的顺序，和网页里其他图一致 */
const COLORS = ['blue', 'orange', 'green', 'purple', 'yellow', 'red'].map((c) => `var(--${c})`)
const FONT = "font-family=\"PingFang SC, -apple-system, 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif\""

/** 估算文字宽度，宁可偏大：中文一个字宽，其他约六成 */
const widthOf = (text: string, size: number) => [...text].reduce((n, c) => n + (c.codePointAt(0)! > 0x2e7f ? 1.02 : /[%％@MW]/.test(c) ? 0.95 : /[A-Z]/.test(c) ? 0.74 : 0.62), 0) * size
/** 数值标签描一圈底色，网格线不会从字上穿过 */
const VALUE = 'font-weight="600" stroke="var(--paper)" stroke-width="4" stroke-linejoin="round" paint-order="stroke"'
const cut = (text: string, size: number, room: number): string => {
  if (widthOf(text, size) <= room) return text
  const chars = [...text]
  while (chars.length && widthOf(`${chars.join('')}…`, size) > room) chars.pop()
  return `${chars.join('')}…`
}
const round = (n: number) => Math.round(n * 100) / 100

/** 从数据里取出要画的系列。选错列时说明有哪些列可选 */
function pick(data: DataTable, o: ChartOptions, report: Report): { labels: string[]; series: Series[]; percent: boolean } | null {
  const has = (name: string, what: string) => {
    if (data.columns.includes(name)) return true
    report(`数据里没有列「${name}」（${what}）`, `可用的列：${data.columns.join('、')}`, 'error')
    return false
  }
  const x = o.x || data.columns.find((c) => c !== o.series)!
  if (!has(x, 'x') || (o.series && !has(o.series, 'series')) || !o.y.every((c) => has(c, 'y'))) return null
  const at = (name: string) => data.columns.indexOf(name)
  const numeric = (c: string) => data.rows.some((r) => readNumber(r[at(c)]!)) && data.rows.every((r) => !r[at(c)] || readNumber(r[at(c)]!))
  const columns = o.y.length ? o.y : data.columns.filter((c) => c !== x && c !== o.series && numeric(c))
  if (!columns.length) {
    report('数据里没有可以画的数字列', `用 y="列名" 指定，可用的列：${data.columns.join('、')}`, 'error')
    return null
  }
  let percent = true
  const bad = new Set<string>()
  const read = (text: string) => {
    if (!text) return null
    const n = readNumber(text)
    if (!n) bad.add(text)
    else if (!n.percent) percent = false
    return n?.value ?? null
  }

  let labels: string[]
  let series: Series[]
  if (o.series) {
    labels = [...new Set(data.rows.map((r) => r[at(x)]!))]
    const names = [...new Set(data.rows.map((r) => r[at(o.series)]!))]
    series = names.map((name) => ({ name, values: labels.map((label) => read(data.rows.find((r) => r[at(x)] === label && r[at(o.series)] === name)?.[at(columns[0]!)] ?? '')) }))
  } else {
    labels = data.rows.map((r) => r[at(x)]!)
    series = columns.map((c) => ({ name: c, values: data.rows.map((r) => read(r[at(c)]!)) }))
  }
  if (bad.size) report(`有不是数字的内容，图里留空：${[...bad].slice(0, 5).join('、')}`, '数值列只写数字，单位写在 unit 里')
  if (series.length > MAX_SERIES) {
    report(`有 ${series.length} 个系列，颜色分不清`, `最多 ${MAX_SERIES} 个，用 y="列名,列名" 选出重要的，其余合并成“其他”`, 'error')
    return null
  }
  if (!series.some((s) => s.values.some((v) => v !== null))) {
    report('没有可以画的数字', undefined, 'error')
    return null
  }
  return { labels, series, percent: percent && series.some((s) => s.values.some((v) => v !== null)) }
}

/** 刻度取整：1、2、2.5、5 的倍数 */
function ticksOf(min: number, max: number, count = 5): number[] {
  const span = max - min || Math.abs(max) || 1
  const raw = span / count
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => span / s <= count + 0.001)!
  const out: number[] = []
  for (let v = Math.floor(min / step + 1e-9) * step; v < max + step * 0.999; v += step) out.push(Number(v.toPrecision(12)))
  return out
}

export function drawChart(data: DataTable, options: ChartOptions, report: Report): { svg: string; alt: string } | null {
  const found = pick(data, options, report)
  if (!found) return null
  const { labels, series, percent } = found
  const suffix = percent ? '%' : ''
  const decimals = Math.min(2, Math.max(0, ...series.flatMap((s) => s.values).map((v) => (v === null ? 0 : (String(v).split('.')[1]?.length ?? 0)))))
  const format = (v: number, places = decimals) => `${v.toLocaleString('zh-CN', { maximumFractionDigits: places })}${suffix}`
  const alt = `${CHART_TYPES[options.type]}${options.title ? `：${options.title}` : ''}${options.unit ? `（${options.unit}）` : ''}。${series.map((s) => `${series.length > 1 ? `${s.name}：` : ''}${labels.map((l, i) => `${l} ${s.values[i] === null ? '无' : format(s.values[i]!)}`).join('，')}`).join('；').slice(0, 600)}`

  const parts: string[] = []
  const text = (x: number, y: number, content: string, extra = '', size = 14, fill = 'var(--ink-2)') => parts.push(`<text x="${round(x)}" y="${round(y)}" font-size="${size}" fill="${fill}" ${extra}>${esc(content)}</text>`)
  let top = 8
  if (options.title) {
    top += 20
    text(0, top, cut(options.title, 18, WIDTH - 140), 'font-weight="600"', 18, 'var(--ink)')
    top += 10
  }
  if (options.unit) text(WIDTH, options.title ? top - 10 : top + 14, `单位：${options.unit}`, 'text-anchor="end"', 13)
  if (options.unit && !options.title) top += 20

  const finish = (height: number) => ({
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${Math.ceil(height)}" width="${WIDTH}" height="${Math.ceil(height)}" ${FONT}>${parts.join('')}</svg>`, alt,
  })
  if (options.type === 'pie') return finish(pie(parts, text, { labels, values: series[0]!.values, top, format, report, extra: series.length > 1 }))

  // ── 图例：两个以上系列才需要 ──
  if (series.length > 1) {
    let x = 0
    top += 20
    series.forEach((s, i) => {
      const name = cut(s.name, 14, 200)
      if (x + 22 + widthOf(name, 14) > WIDTH) {
        x = 0
        top += 22
      }
      parts.push(`<rect x="${round(x)}" y="${top - 11}" width="12" height="12" rx="2" fill="${COLORS[i]}"/>`)
      text(x + 18, top, name)
      x += 18 + widthOf(name, 14) + 22
    })
    top += 6
  }
  top += 18

  if (options.highlight && !labels.includes(options.highlight)) report(`没有叫「${options.highlight}」的分类，没有突出显示`, `可用：${labels.slice(0, 12).join('、')}`)
  const color = (s: number, i: number) => (series.length > 1 ? COLORS[s]! : options.highlight && labels.includes(options.highlight) ? (labels[i] === options.highlight ? 'var(--ramp-5)' : 'var(--ramp-2)') : 'var(--ramp-4)')
  return finish((options.type === 'hbar' ? hbar : columns)(parts, text, { labels, series, top, format, color, type: options.type, report }))
}

type Text = (x: number, y: number, content: string, extra?: string, size?: number, fill?: string) => void
interface Plot {
  labels: string[]
  series: Series[]
  top: number
  format: (v: number, places?: number) => string
  color: (series: number, index: number) => string
  type: ChartType
  report: Report
}

const placesOf = (ticks: number[]) => Math.max(0, ...ticks.map((t) => String(Math.abs(t)).split('.')[1]?.length ?? 0))

/** 离轴的一端是圆角 */
function bar(x: number, y: number, w: number, h: number, round4: 'up' | 'down' | 'right' | 'left' | '', fill: string): string {
  const r = round4 ? Math.min(3, w / 2, h / 2) : 0
  const [x2, y2] = [x + w, y + h]
  const p = (...n: number[]) => n.map(round).join(' ')
  const d = {
    up: `M${p(x, y2)}V${p(y + r)}Q${p(x, y, x + r, y)}H${p(x2 - r)}Q${p(x2, y, x2, y + r)}V${p(y2)}Z`,
    down: `M${p(x, y)}V${p(y2 - r)}Q${p(x, y2, x + r, y2)}H${p(x2 - r)}Q${p(x2, y2, x2, y2 - r)}V${p(y)}Z`,
    right: `M${p(x, y)}H${p(x2 - r)}Q${p(x2, y, x2, y + r)}V${p(y2 - r)}Q${p(x2, y2, x2 - r, y2)}H${p(x)}Z`,
    left: `M${p(x2, y)}H${p(x + r)}Q${p(x, y, x, y + r)}V${p(y2 - r)}Q${p(x, y2, x + r, y2)}H${p(x2)}Z`,
    '': `M${p(x, y)}H${p(x2)}V${p(y2)}H${p(x)}Z`,
  }[round4]
  return `<path d="${d}" fill="${fill}"/>`
}

/** 柱状图、堆叠柱状图和折线图：分类在横轴 */
function columns(parts: string[], text: Text, { labels, series, top, format, color, type, report }: Plot): number {
  const stacked = type === 'stacked'
  const values = series.flatMap((s) => s.values).filter((v) => v !== null)
  const sums = (sign: number) => labels.map((_, i) => series.reduce((n, s) => n + Math.max(0, (s.values[i] ?? 0) * sign), 0))
  let [min, max] = stacked ? [-Math.max(0, ...sums(-1)), Math.max(0, ...sums(1))] : [Math.min(...values), Math.max(...values)]
  // 柱子的长短代表大小，必须从 0 开始；折线看走势，数值都很大时可以不从 0 开始
  if (type !== 'line' || min < 0 || min < max * 0.6 || min === max) [min, max] = [Math.min(0, min), Math.max(0, max)]
  if (min === max) max = 1
  let ticks = ticksOf(min, max)
  // 不从 0 开始的折线，最低点下面留一格，写得下数字
  if (type === 'line' && ticks[0]! > 0 && min - ticks[0]! < (ticks.at(-1)! - ticks[0]!) * 0.1) ticks = [Number((ticks[0]! * 2 - ticks[1]!).toPrecision(12)), ...ticks]
  ;[min, max] = [ticks[0]!, ticks.at(-1)!]
  const places = placesOf(ticks)
  const left = Math.max(...ticks.map((t) => widthOf(format(t, places), 13))) + 12
  const right = type === 'line' ? 10 : 0
  const [plotW, plotH] = [WIDTH - left - right, 250]
  const bottom = top + plotH
  const y = (v: number) => bottom - ((v - min) / (max - min)) * plotH
  for (const t of ticks) {
    parts.push(`<line x1="${round(left)}" x2="${WIDTH}" y1="${round(y(t))}" y2="${round(y(t))}" stroke="var(--line)" stroke-width="${t === 0 ? 1.4 : 0.8}"/>`)
    text(left - 10, y(t) + 4.5, format(t, places), 'text-anchor="end"', 13)
  }

  const slot = plotW / labels.length
  const center = (i: number) => left + slot * (i + 0.5)
  if (type === 'line') {
    series.forEach((s, k) => {
      const points = s.values.map((v, i) => (v === null ? null : [center(i), y(v)] as const))
      let d = ''
      points.forEach((p, i) => p && (d += `${points[i - 1] ? 'L' : 'M'}${round(p[0])} ${round(p[1])}`))
      parts.push(`<path d="${d}" fill="none" stroke="${series.length > 1 ? COLORS[k] : 'var(--ramp-4)'}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`)
      points.forEach((p, i) => {
        const alone = !points[i - 1] && !points[i + 1]
        if (p && (labels.length <= 16 || alone)) parts.push(`<circle cx="${round(p[0])}" cy="${round(p[1])}" r="4" fill="${series.length > 1 ? COLORS[k] : 'var(--ramp-4)'}" stroke="var(--paper)" stroke-width="2"/>`)
      })
    })
    if (series.length === 1) {
      // 只标最高、最低和最后一个，其余看刻度
      const s = series[0]!.values
      const known = s.flatMap((v, i) => (v === null ? [] : [i]))
      const marks = labels.length <= 8 ? known : [...new Set([known.reduce((a, b) => (s[b]! > s[a]! ? b : a)), known.reduce((a, b) => (s[b]! < s[a]! ? b : a)), known.at(-1)!])]
      for (const i of marks) {
        const low = (s[i - 1] ?? -Infinity) > s[i]! && (s[i + 1] ?? -Infinity) > s[i]!
        const half = widthOf(format(s[i]!), 13) / 2
        text(Math.min(center(i), WIDTH - half), y(s[i]!) + (low && y(s[i]!) + 24 < bottom ? 20 : -11), format(s[i]!), `text-anchor="middle" ${VALUE}`, 13, 'var(--ink)')
      }
    }
  } else if (stacked) {
    const w = Math.min(64, slot * 0.62)
    labels.forEach((_, i) => {
      const edge = { up: 0, down: 0 }
      const last = { up: -1, down: -1 }
      series.forEach((s, k) => (s.values[i] ? (last[s.values[i]! > 0 ? 'up' : 'down'] = k) : 0))
      series.forEach((s, k) => {
        const v = s.values[i]
        if (!v) return
        const side = v > 0 ? 'up' : 'down'
        const [from, to] = [edge[side], edge[side] + v]
        edge[side] = to
        const [a, b] = [Math.min(y(from), y(to)), Math.max(y(from), y(to))]
        // 每段之间留 2 像素，不靠描边区分
        const gap = last[side] === k ? 0 : 2
        parts.push(bar(center(i) - w / 2, a + (side === 'up' ? gap : 0), w, Math.max(0.5, b - a - gap), last[side] === k ? side : '', COLORS[k]!))
      })
      if (labels.length <= 14 && edge.up) text(center(i), y(edge.up) - 8, format(edge.up), `text-anchor="middle" ${VALUE}`, 13, 'var(--ink)')
    })
  } else {
    const group = Math.min(series.length * 46, slot * 0.72)
    const w = (group - 2 * (series.length - 1)) / series.length
    const widest = Math.max(...values.map((v) => widthOf(format(v), 13)))
    const show = widest <= (series.length === 1 ? slot - 4 : w + 2)
    series.forEach((s, k) => s.values.forEach((v, i) => {
      if (v === null) return
      const x = center(i) - group / 2 + k * (w + 2)
      const [a, b] = [Math.min(y(v), y(0)), Math.max(y(v), y(0))]
      if (v) parts.push(bar(x, a, w, Math.max(0.5, b - a), v > 0 ? 'up' : 'down', color(k, i)))
      if (show) text(x + w / 2, v >= 0 ? a - 8 : b + 17, format(v), `text-anchor="middle" ${VALUE}`, 13, 'var(--ink)')
    }))
  }

  // 横轴文字：放不下时折成两行，再放不下就隔几个标一个
  const fits = labels.every((l) => widthOf(l, 13) <= slot - 6)
  const wrapped = labels.map((l) => (fits ? [l] : fold(l, 13, slot - 6)))
  const ok = wrapped.every((w) => w.length <= 2 && w.every((line) => widthOf(line, 13) <= slot - 2))
  const every = ok ? 1 : Math.max(1, Math.ceil((Math.max(...labels.map((l) => widthOf(l, 13))) + 14) / slot))
  if (!ok && type !== 'line' && every > 1) report('分类的名称太长，横轴放不下，只标出了一部分', '改用 type="hbar"，名称写在左边')
  let deep = 1
  labels.forEach((l, i) => {
    if (i % every) return
    const lines = ok ? wrapped[i]! : [l]
    deep = Math.max(deep, lines.length)
    const half = widthOf(lines[0]!, 13) / 2
    const at = Math.max(half, Math.min(WIDTH - half, center(i)))
    lines.forEach((line, n) => text(at, bottom + 22 + n * 17, line, 'text-anchor="middle"', 13))
  })
  return bottom + 22 + (deep - 1) * 17 + 10
}

function fold(label: string, size: number, room: number): string[] {
  const out = ['']
  for (const word of label.match(/[A-Za-z0-9.%_-]+|[^]/gu) ?? []) {
    if (out.at(-1) && widthOf(out.at(-1)! + word, size) > room) out.push('')
    out[out.length - 1] += word
  }
  return out.map((l) => l.trim())
}

/** 条形图：分类写在左边，适合名称长、项目多的情况 */
function hbar(parts: string[], text: Text, { labels, series, top, format, color }: Plot): number {
  const values = series.flatMap((s) => s.values).filter((v) => v !== null)
  const [min, max] = [Math.min(0, ...values), Math.max(0, ...values)]
  const left = Math.min(230, Math.max(...labels.map((l) => widthOf(l, 14)))) + 18
  const tail = Math.max(...values.map((v) => widthOf(format(v), 13))) + 10
  const head = min < 0 ? tail : 0
  const room = WIDTH - left - tail - head
  const x = (v: number) => left + head + ((v - min) / (max - min || 1)) * room
  const thick = series.length === 1 ? 20 : 15
  const line = series.length * (thick + 2) + (series.length === 1 ? 14 : 18)
  labels.forEach((label, i) => {
    const y0 = top + i * line
    text(left - 14, y0 + (series.length * (thick + 2) - 2) / 2 + 5, cut(label, 14, 230), 'text-anchor="end"', 14, 'var(--ink)')
    series.forEach((s, k) => {
      const v = s.values[i]
      if (v === null || v === undefined) return
      const y = y0 + k * (thick + 2)
      const [a, b] = [Math.min(x(v), x(0)), Math.max(x(v), x(0))]
      if (v) parts.push(bar(a, y, Math.max(0.5, b - a), thick, v > 0 ? 'right' : 'left', color(k, i)))
      text(v >= 0 ? b + 7 : a - 7, y + thick / 2 + 4.5, format(v), `text-anchor="${v >= 0 ? 'start' : 'end'}" font-weight="600"`, 13, 'var(--ink)')
    })
  })
  const bottom = top + labels.length * line - (series.length === 1 ? 14 : 18)
  parts.push(`<line x1="${round(x(0))}" x2="${round(x(0))}" y1="${round(top - 4)}" y2="${round(bottom + 4)}" stroke="var(--line)" stroke-width="1.4"/>`)
  return bottom + 12
}

/** 环形图：名称、数值和占比写在右边，不会互相压到 */
function pie(parts: string[], text: Text, { labels, values, top, format, report, extra }: { labels: string[]; values: (number | null)[]; top: number; format: (v: number) => string; report: Report; extra: boolean }): number {
  if (extra) report('环形图只画第一个数字列', '用 y="列名" 指定要画哪一列')
  if (values.some((v) => (v ?? 0) < 0)) report('环形图不能表示负数，已忽略', '有负数时用 type="bar"')
  let items = labels.map((label, i) => ({ label, value: Math.max(0, values[i] ?? 0) })).filter((d) => d.value > 0)
  if (items.length > MAX_SERIES) {
    // 只有六种颜色，小的合并
    const order = [...items].sort((a, b) => b.value - a.value)
    const keep = new Set(order.slice(0, MAX_SERIES - 1))
    const rest = items.filter((d) => !keep.has(d))
    items = [...items.filter((d) => keep.has(d)), { label: `其他 ${rest.length} 项`, value: rest.reduce((n, d) => n + d.value, 0) }]
  }
  const total = items.reduce((n, d) => n + d.value, 0)
  const [r, hole] = [116, 68]
  const height = Math.max(r * 2 + 16, items.length * 34 + 12)
  const [cx, cy] = [170, top + 8 + height / 2]
  let angle = -Math.PI / 2
  items.forEach((d, i) => {
    const sweep = (d.value / total) * Math.PI * 2
    const end = angle + sweep
    const at = (a: number, radius: number) => `${round(cx + Math.cos(a) * radius)} ${round(cy + Math.sin(a) * radius)}`
    if (items.length === 1) parts.push(`<circle cx="${cx}" cy="${cy}" r="${(r + hole) / 2}" fill="none" stroke="${COLORS[0]}" stroke-width="${r - hole}"/>`)
    else {
      const large = sweep > Math.PI ? 1 : 0
      parts.push(`<path d="M${at(angle, r)}A${r} ${r} 0 ${large} 1 ${at(end, r)}L${at(end, hole)}A${hole} ${hole} 0 ${large} 0 ${at(angle, hole)}Z" fill="${COLORS[i]}" stroke="var(--paper)" stroke-width="2"/>`)
    }
    angle = end
  })
  const x = 360
  let y = cy - (items.length * 34) / 2 + 22
  items.forEach((d, i) => {
    parts.push(`<rect x="${x}" y="${round(y - 12)}" width="13" height="13" rx="2" fill="${COLORS[i]}"/>`)
    text(x + 24, y, cut(d.label, 15, 220), '', 15, 'var(--ink)')
    text(x + 330, y, `${round((d.value / total) * 1000) / 10}%`.replace(/(\.\d)\d*%/, '$1%'), 'text-anchor="end" font-weight="600"', 15, 'var(--ink)')
    text(WIDTH, y, format(d.value), 'text-anchor="end"', 14)
    y += 34
  })
  return top + 8 + height + 8
}
