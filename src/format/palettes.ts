/**
 * 飞书文档模式的配色，只用于图表和部分文字（标题、链接、彩色文字、列表符号、状态标记）。
 * 页面底色、表格、高亮块等固定不变，和飞书文档保持一致。
 *
 * 每套建立在一种明确的配色关系上（单色渐变、三角、类似色、互补等），
 * 其余颜色在 OKLCH 里推导，对比度不够时自动调整明度。
 */

type Lch = [lightness: number, chroma: number, hue: number]
type Hue = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple'
type Pair = [light: string, dark: string]

interface Spec {
  name: string
  label: string
  /** 配色关系 */
  scheme: string
  look: string
  fit: string
  /** 主色：标题、按钮、流程图的起止 */
  key: [Lch, Lch]
  /** 链接和选中状态 */
  accent: [Lch, Lch]
  /** 点缀：列表符号、目录标记、流程图的判断 */
  spark: [Lch, Lch]
  /** 单色渐变从浅端到深端的色相，以及最浓处的彩度 */
  ramp: { from: number; to: number; chroma: number }
  /** 六种颜色在这套配色关系里落在哪个色相，以及彩度倍数 */
  hues: Record<Hue, [hue: number, chroma: number]>
}

const SPECS: Spec[] = [
  {
    name: 'indigo', label: '靛青', scheme: '单色渐变', look: '同一种蓝，从晨雾到深夜。干净、理性，层次全靠深浅。', fit: '大多数文档，尤其是方案和汇报',
    key: [[0.3, 0.125, 272], [0.86, 0.06, 262]], accent: [[0.44, 0.17, 268], [0.79, 0.105, 262]], spark: [[0.6, 0.165, 262], [0.72, 0.13, 258]],
    ramp: { from: 232, to: 276, chroma: 0.17 },
    hues: { red: [14, 0.95], orange: [292, 0.75], yellow: [226, 0.62], green: [208, 0.78], blue: [262, 1.1], purple: [280, 1.05] },
  },
  {
    name: 'enamel', label: '珐琅', scheme: '三角配色', look: '孔雀青、梅紫、琥珀，三色各隔 120 度，像掐丝珐琅，鲜明又平衡。', fit: '产品介绍、对比和多主题内容',
    key: [[0.31, 0.066, 212], [0.87, 0.055, 200]], accent: [[0.44, 0.09, 212], [0.81, 0.085, 205]], spark: [[0.72, 0.15, 72], [0.79, 0.135, 76]],
    ramp: { from: 188, to: 226, chroma: 0.1 },
    hues: { red: [350, 1.1], orange: [56, 1.1], yellow: [80, 1.15], green: [176, 0.95], blue: [218, 1.05], purple: [324, 1.15] },
  },
  {
    name: 'grove', label: '雾林', scheme: '类似色，冷', look: '苔绿、松绿到湖青，相邻的色相自然过渡，像清晨的树林。', fit: '长文、手册、研究和可持续主题',
    key: [[0.31, 0.065, 164], [0.87, 0.07, 150]], accent: [[0.42, 0.088, 166], [0.81, 0.09, 158]], spark: [[0.68, 0.125, 128], [0.78, 0.13, 128]],
    ramp: { from: 122, to: 182, chroma: 0.115 },
    hues: { red: [32, 0.85], orange: [72, 0.85], yellow: [104, 1.05], green: [152, 1.05], blue: [198, 0.92], purple: [228, 0.72] },
  },
  {
    name: 'sunset', label: '落日', scheme: '类似色，暖', look: '酒红渐变到玫瑰、杏色和琥珀，浓郁而柔软。', fit: '故事、品牌、文化和人物',
    key: [[0.33, 0.115, 8], [0.88, 0.06, 38]], accent: [[0.46, 0.155, 10], [0.81, 0.1, 22]], spark: [[0.72, 0.15, 52], [0.79, 0.13, 56]],
    ramp: { from: 72, to: 2, chroma: 0.165 },
    hues: { red: [14, 1.15], orange: [44, 1.15], yellow: [74, 1.15], green: [116, 0.72], blue: [318, 0.75], purple: [346, 1.05] },
  },
  {
    name: 'bronze', label: '青铜', scheme: '互补色', look: '深青蓝压底，铜橙提亮，冷暖相对，沉稳有张力。', fit: '数据报告、战略和对外材料',
    key: [[0.295, 0.066, 242], [0.87, 0.06, 66]], accent: [[0.43, 0.098, 242], [0.8, 0.085, 238]], spark: [[0.65, 0.14, 50], [0.75, 0.125, 54]],
    ramp: { from: 225, to: 246, chroma: 0.105 },
    hues: { red: [30, 1.15], orange: [52, 1.15], yellow: [76, 1], green: [206, 0.75], blue: [242, 1.05], purple: [266, 0.8] },
  },
  {
    name: 'iris', label: '鸢尾', scheme: '分裂互补', look: '紫罗兰为主，鼠尾草绿和香槟黄作陪，优雅、轻盈。', fit: '设计、创意和团队介绍',
    key: [[0.32, 0.12, 303], [0.88, 0.055, 310]], accent: [[0.46, 0.155, 302], [0.81, 0.1, 306]], spark: [[0.74, 0.105, 92], [0.82, 0.1, 94]],
    ramp: { from: 328, to: 292, chroma: 0.145 },
    hues: { red: [4, 1], orange: [62, 0.9], yellow: [94, 1], green: [150, 0.88], blue: [278, 0.95], purple: [306, 1.1] },
  },
  {
    name: 'graphite', label: '石墨', scheme: '无彩色', look: '从白到黑的一条灰阶，只留一处朱红。锋利、克制。', fit: '技术文档、制度和正式文件',
    key: [[0.2, 0.002, 260], [0.95, 0, 0]], accent: [[0.32, 0.004, 260], [0.88, 0, 0]], spark: [[0.585, 0.215, 29], [0.68, 0.195, 30]],
    ramp: { from: 260, to: 260, chroma: 0.004 },
    hues: { red: [29, 1.35], orange: [60, 0.1], yellow: [90, 0.14], green: [160, 0.08], blue: [250, 0.09], purple: [300, 0.08] },
  },
]

const HUE_NAMES: Hue[] = ['red', 'orange', 'yellow', 'green', 'blue', 'purple']

// ───────────────────────── 颜色换算 ─────────────────────────

const toRgb = ([l, c, h]: Lch): number[] => {
  const [a, b] = [c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)]
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ]
}

/** 超出屏幕色域时只降低彩度，不改变色相和明度 */
export function toHex([l, c, h]: Lch): string {
  let chroma = c
  while (chroma > 0 && toRgb([l, chroma, h]).some((v) => v < -0.0005 || v > 1.0005)) chroma -= 0.002
  const channel = (v: number) => {
    const x = Math.min(1, Math.max(0, v))
    return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)).toString(16).padStart(2, '0')
  }
  return `#${toRgb([l, Math.max(0, chroma), h]).map(channel).join('')}`
}

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export const contrast = (a: string, b: string): number => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number]
  return (high + 0.05) / (low + 0.05)
}

/** 调整明度，直到和每个参照色的对比度都达标 */
function readable([l, c, h]: Lch, against: string[], ratio: number, step: number): string {
  let lightness = l
  while (lightness > 0.05 && lightness < 0.99 && against.some((x) => contrast(toHex([lightness, c, h]), x) < ratio)) lightness += step
  return toHex([lightness, c, h])
}

// ───────────────────────── 推导 ─────────────────────────

/** 每个角色在浅色、深色下的 [明度, 彩度]。偏黄的色相要更亮才干净，用第二组 */
const ROLES: Record<'mark' | 'markDeep' | 'block' | 'blockDeep' | 'edge' | 'text' | 'solid', { base: [[number, number], [number, number]]; warm: [[number, number], [number, number]] }> = {
  mark: { base: [[0.912, 0.052], [0.38, 0.062]], warm: [[0.94, 0.078], [0.4, 0.06]] },
  markDeep: { base: [[0.82, 0.095], [0.46, 0.09]], warm: [[0.88, 0.122], [0.48, 0.084]] },
  block: { base: [[0.962, 0.02], [0.262, 0.036]], warm: [[0.972, 0.032], [0.27, 0.034]] },
  blockDeep: { base: [[0.93, 0.04], [0.32, 0.05]], warm: [[0.948, 0.06], [0.33, 0.048]] },
  edge: { base: [[0.89, 0.042], [0.41, 0.06]], warm: [[0.9, 0.068], [0.43, 0.058]] },
  text: { base: [[0.44, 0.125], [0.82, 0.088]], warm: [[0.47, 0.095], [0.86, 0.098]] },
  solid: { base: [[0.56, 0.125], [0.69, 0.112]], warm: [[0.74, 0.135], [0.79, 0.118]] },
}
const isWarm = (hue: number) => hue >= 64 && hue <= 112

const MODES = [0, 1] as const
/** 浅色模式往深调，深色模式往亮调 */
const step = (m: 0 | 1) => (m ? 0.01 : -0.01)
const level = (role: keyof typeof ROLES, [h, scale]: [number, number], m: 0 | 1): Lch => {
  const [l, c] = (isWarm(h) ? ROLES[role].warm : ROLES[role].base)[m]
  return [l, c * scale, h]
}

/** 底色里的颜色按字面意思来：红就是红，黄就是黄 */
const PLAIN: Record<Hue, [number, number]> = { red: [22, 1], orange: [56, 1], yellow: [94, 1], green: [152, 0.9], blue: [258, 0.9], purple: [306, 0.95] }

/** 与配色无关的颜色：纸、墨、线条、高亮块和文字底色 */
const FIXED: Record<string, Pair> = (() => {
  const out: Record<string, Pair> = {}
  const both = (name: string, make: (mode: 0 | 1) => string) => (out[name] = MODES.map(make) as Pair)
  const gray = (name: string, light: [number, number], dark: [number, number]) => both(name, (m) => toHex([...(m ? dark : light), 262] as Lch))
  gray('paper', [1, 0], [0.205, 0.003])
  gray('ground', [0.975, 0.002], [0.178, 0.003])
  gray('fill', [0.966, 0.003], [0.255, 0.004])
  gray('line', [0.9, 0.005], [0.36, 0.006])
  gray('ink', [0.255, 0.014], [0.925, 0.003])
  gray('ink-2', [0.48, 0.014], [0.745, 0.006])
  gray('ink-3', [0.62, 0.012], [0.6, 0.007])
  const ink = out.ink!
  HUE_NAMES.forEach((name, i) => {
    both(`block-${i + 1}`, (m) => toHex(level('block', PLAIN[name], m)))
    both(`block-${i + 8}`, (m) => toHex(level('blockDeep', PLAIN[name], m)))
    both(`edge-${i + 1}`, (m) => toHex(level('edge', PLAIN[name], m)))
    // 正文会直接压在底色上，底色迁就正文
    both(`bg-${i + 1}`, (m) => readable(level('mark', PLAIN[name], m), [ink[m]], 7, -step(m)))
    both(`bg-${i + 8}`, (m) => readable(level('markDeep', PLAIN[name], m), [ink[m]], 4.8, -step(m)))
  })
  gray('bg-7', [0.915, 0.004], [0.4, 0.006])
  gray('bg-14', [0.82, 0.006], [0.48, 0.007])
  gray('bg-15', [0.957, 0.003], [0.3, 0.005])
  gray('block-7', [0.945, 0.003], [0.31, 0.005])
  gray('block-14', [0.905, 0.004], [0.37, 0.006])
  gray('block-15', [0.97, 0.002], [0.258, 0.004])
  gray('edge-7', [0.84, 0.005], [0.45, 0.007])
  gray('gray', [0.62, 0.008], [0.62, 0.008])
  both('fc-7', (m) => readable([m ? 0.74 : 0.52, 0.01, 262], [out.paper![m], out['block-14']![m]], 4.6, step(m)))
  both('danger', (m) => readable(m ? [0.75, 0.13, 20] : [0.5, 0.18, 20], [out.paper![m], out['block-1']![m]], 4.6, step(m)))
  return out
})()

function derive(spec: Spec): Record<string, Pair> {
  const out: Record<string, Pair> = { ...FIXED }
  const both = (name: string, make: (mode: 0 | 1) => string) => (out[name] = MODES.map(make) as Pair)
  const paper = FIXED.paper!
  const ink = FIXED.ink!
  const blocks = (m: 0 | 1) => HUE_NAMES.flatMap((_, i) => [FIXED[`block-${i + 1}`]![m], FIXED[`block-${i + 8}`]![m]])

  // ── 文字 ──
  HUE_NAMES.forEach((name, i) => {
    both(`fc-${i + 1}`, (m) => readable(level('text', spec.hues[name], m), [paper[m], FIXED.fill![m], ...blocks(m)], 4.6, step(m)))
    both(name, (m) => toHex(level('solid', spec.hues[name], m)))
  })
  both('title', (m) => readable(spec.key[m], [paper[m]], 9, step(m)))
  both('accent', (m) => readable(spec.accent[m], [paper[m], FIXED.fill![m], ...blocks(m)], 4.6, step(m)))
  both('accent-soft', (m) => toHex([m ? 0.32 : 0.945, Math.min(0.035, spec.accent[m][1] * 0.32), spec.accent[m][2]]))
  both('spark', (m) => toHex(spec.spark[m]))
  both('button', (m) => toHex(spec.key[m]))
  both('button-hover', (m) => toHex([spec.key[m][0] + (m ? 0.05 : 0.08), spec.key[m][1], spec.key[m][2]]))
  both('on-button', (m) => (m ? paper[1] : '#ffffff'))

  // ── 图表 ──
  // 单色渐变：1 最接近底色，6 最突出。适合表示大小、先后和程度。
  // 深色模式里明暗对调，但浅的一端始终是 from 的色相，看起来还是同一条渐变
  const { from, to, chroma: peak } = spec.ramp
  const shades = [0.93, 0.84, 0.72, 0.58, 0.44, 0.31]
  const turn = (((to - from) % 360) + 540) % 360 - 180
  shades.forEach((l, i) => {
    const t = i / (shades.length - 1)
    // 两端收敛，中间最浓
    const c = peak * Math.sin(Math.PI * (0.16 + 0.68 * t))
    both(`ramp-${i + 1}`, (m) => toHex([m ? 0.95 - l * 0.68 : l, c, from + turn * (m ? 1 - t : t)]))
  })
  // 填充色：思维导图的分支用浅的，饼图用深一级的
  HUE_NAMES.forEach((name, i) => {
    both(`tint-${i + 1}`, (m) => toHex(level('blockDeep', spec.hues[name], m)))
    both(`tone-${i + 1}`, (m) => readable(level('markDeep', spec.hues[name], m), [ink[m]], 4.8, -step(m)))
    both(`label-${i + 1}`, (m) => readable(level('text', spec.hues[name], m), [out[`tint-${i + 1}`]![m]], 4.6, step(m)))
  })
  // 流程图：普通节点用渐变的浅端，判断用点缀色，起止用主色实底
  both('d-node', (m) => toHex([m ? 0.27 : 0.96, peak * (m ? 0.28 : 0.14), m ? to : from]))
  both('d-node-edge', (m) => toHex([m ? 0.62 : 0.58, peak * 0.75, to]))
  both('d-node-ink', (m) => ink[m])
  both('d-decision', (m) => toHex([m ? 0.33 : 0.955, spec.spark[m][1] * (m ? 0.32 : 0.28), spec.spark[m][2]]))
  both('d-decision-edge', (m) => toHex(spec.spark[m]))
  both('d-decision-ink', (m) => ink[m])
  out['d-terminal'] = out.button!
  out['d-terminal-edge'] = out.button!
  out['d-terminal-ink'] = out['on-button']!
  return out
}

// ───────────────────────── 对外 ─────────────────────────

export interface Palette extends Pick<Spec, 'name' | 'label' | 'scheme' | 'look' | 'fit'> {
  colors: Record<string, Pair>
  /** 选择器里显示的代表色 */
  swatches: string[]
}

export const PALETTES: Palette[] = SPECS.map((spec) => {
  const colors = derive(spec)
  const solid = (h: Hue) => colors[h]![0]
  const swatches = {
    indigo: [6, 5, 4, 3, 2].map((n) => colors[`ramp-${n}`]![0]), grove: [6, 5, 4, 3, 2].map((n) => colors[`ramp-${n}`]![0]), sunset: [6, 5, 4, 3, 2].map((n) => colors[`ramp-${n}`]![0]),
    graphite: [colors['ramp-6']![0], colors['ramp-4']![0], colors['ramp-2']![0], colors.spark![0]],
  }[spec.name] ?? [colors.button![0], solid('blue'), solid('purple'), solid('green'), colors.spark![0]]
  return { name: spec.name, label: spec.label, scheme: spec.scheme, look: spec.look, fit: spec.fit, colors, swatches }
})

export const DEFAULT_PALETTE = PALETTES[0]!
export const paletteOf = (name: string): Palette => PALETTES.find((p) => p.name === name) ?? DEFAULT_PALETTE

export const paletteCss = (palette: Palette): string =>
  `:root{${Object.entries(palette.colors).map(([k, [light, dark]]) => `--${k}:light-dark(${light},${dark})`).join(';')}}`

/** SVG 作为图片插入时读不到网页的变量，把 var(--blue) 这类写法换成配色里的实际颜色 */
export const paintSvg = (svg: string, palette: Palette, dark = false): string =>
  svg.replace(/var\(\s*--([\w-]+)\s*(?:,[^()]*)?\)/g, (whole, name: string) => palette.colors[name]?.[dark ? 1 : 0] ?? whole)
