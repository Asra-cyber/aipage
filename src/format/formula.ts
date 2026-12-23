import type { SheetData } from './types.ts'

type Value = number | string
const FUNCTIONS: Record<string, (n: number[]) => number> = {
  SUM: (n) => n.reduce((a, b) => a + b, 0),
  AVERAGE: (n) => n.reduce((a, b) => a + b, 0) / n.length,
  MAX: (n) => Math.max(...n),
  MIN: (n) => Math.min(...n),
  COUNT: (n) => n.length,
  PRODUCT: (n) => n.reduce((a, b) => a * b, 1),
  ABS: ([a = 0]) => Math.abs(a),
  ROUND: ([a = 0, digits = 0]) => Math.round((a + Number.EPSILON) * 10 ** digits) / 10 ** digits,
}

class Unsupported extends Error {}

const TOKEN = /\s*(?:(\d+(?:\.\d+)?%?)|\$?([A-Z]{1,2})\$?(\d+)(?!\()|([A-Z]+)(?=\()|([-+*/^(),:]))/iy

/** 网页里显示公式的计算结果。只支持四则运算和常用函数，其他公式返回 null，由飞书计算 */
export function evaluateSheet(data: SheetData): (string | null)[][] {
  const cache = new Map<string, Value>()
  const visiting = new Set<string>()

  const cell = (r: number, c: number): Value => {
    const key = `${r},${c}`
    if (cache.has(key)) return cache.get(key)!
    const source = data.rows[r]?.[c]
    if (!source) return ''
    if (typeof source.value === 'number') return source.value
    if (typeof source.value !== 'object' || source.value.type !== 'formula') return source.text
    if (visiting.has(key)) throw new Unsupported()
    visiting.add(key)
    const value = calculate(source.text.slice(1))
    visiting.delete(key)
    cache.set(key, value)
    return value
  }
  const toNumber = (v: Value): number => {
    if (v === '') return 0
    if (typeof v === 'number') return v
    const percent = v.match(/^(-?[\d.]+)%$/)
    if (percent) return Number(percent[1]) / 100
    throw new Unsupported()
  }

  function calculate(text: string): number {
    const tokens: RegExpExecArray[] = []
    TOKEN.lastIndex = 0
    while (TOKEN.lastIndex < text.trimEnd().length) {
      const token = TOKEN.exec(text)
      if (!token) throw new Unsupported()
      tokens.push(token)
    }
    let at = 0
    const peek = () => tokens[at]?.[5]
    const take = (symbol: string) => {
      if (tokens[at++]?.[5] !== symbol) throw new Unsupported()
    }
    const position = (t: RegExpExecArray): [number, number] => {
      const col = [...t[2]!.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1
      return [Number(t[3]) - 1, col]
    }
    /** 函数的一个参数：区域或表达式。区域里的文字和空格子不参与计算 */
    const argument = (): number[] => {
      const start = tokens[at]
      if (start?.[2] && tokens[at + 1]?.[5] === ':' && tokens[at + 2]?.[2]) {
        const [[r1, c1], [r2, c2]] = [position(start), position(tokens[at + 2]!)]
        at += 3
        const out: number[] = []
        for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
          for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
            const v = cell(r, c)
            if (typeof v === 'number' || /^-?[\d.]+%$/.test(v)) out.push(toNumber(v))
          }
        }
        return out
      }
      return [sum()]
    }
    const atom = (): number => {
      const t = tokens[at++]
      if (!t) throw new Unsupported()
      if (t[1]) return t[1].endsWith('%') ? Number.parseFloat(t[1]) / 100 : Number(t[1])
      if (t[2]) return toNumber(cell(...position(t)))
      if (t[4]) {
        const run = FUNCTIONS[t[4].toUpperCase()]
        if (!run) throw new Unsupported()
        take('(')
        const values = argument()
        while (peek() === ',') {
          at++
          values.push(...argument())
        }
        take(')')
        return run(values)
      }
      if (t[5] === '-') return -atom()
      if (t[5] !== '(') throw new Unsupported()
      const value = sum()
      take(')')
      return value
    }
    const power = (): number => {
      const base = atom()
      if (peek() !== '^') return base
      at++
      return base ** power()
    }
    const product = (): number => {
      let value = power()
      while (peek() === '*' || peek() === '/') value = tokens[at++]![5] === '*' ? value * power() : value / power()
      return value
    }
    const sum = (): number => {
      let value = product()
      while (peek() === '+' || peek() === '-') value = tokens[at++]![5] === '+' ? value + product() : value - product()
      return value
    }
    const result = sum()
    if (at !== tokens.length || !Number.isFinite(result)) throw new Unsupported()
    return result
  }

  return data.rows.map((row, r) =>
    row.map((source, c) => {
      if (typeof source.value !== 'object' || source.value.type !== 'formula') return null
      try {
        return String(Number(toNumber(cell(r, c)).toPrecision(12)))
      } catch (err) {
        if (err instanceof Unsupported) {
          visiting.clear()
          return null
        }
        throw err
      }
    }),
  )
}
