import { attr, childElements, type Element, textContent } from './source.ts'
import { parseTime } from './text.ts'
import type { BaseData, FieldKind, FieldValue, Merge, Problem, SheetCell, SheetData } from './types.ts'

type Report = (message: string, hint?: string, level?: Problem['level']) => void

export interface Grid {
  rows: number
  cols: number
  /** 被合并覆盖的位置为 null */
  cells: (Element | null)[][]
  merges: Merge[]
  widths: number[] | null
  headerRow: boolean
  headerColumn: boolean
  headerRows: number
}

const rowsOf = (el: Element): Element[] =>
  childElements(el).flatMap((c) => (c.tagName === 'tr' ? [c] : /^t(head|body|foot)$/.test(c.tagName) ? rowsOf(c) : []))

const span = (el: Element, name: string) => Math.min(1000, Math.max(1, Number.parseInt(attr(el, name) ?? '1', 10) || 1))
const pixels = (value: string | undefined) => Number.parseInt(value?.match(/^\s*(\d+)(?:px)?\s*$/)?.[1] ?? '', 10) || 0
const widthOf = (el: Element) => pixels(attr(el, 'width')) || pixels(attr(el, 'style')?.match(/(?:^|;)\s*width\s*:\s*([^;]+)/i)?.[1])

/** 展开行列合并，得到规整的单元格矩阵 */
export function readGrid(table: Element): Grid {
  const source = rowsOf(table).map((tr) => childElements(tr).filter((c) => c.tagName === 'td' || c.tagName === 'th'))
  const cells: (Element | null | undefined)[][] = source.map(() => [])
  const merges: Merge[] = []
  source.forEach((line, r) => {
    let c = 0
    for (const cell of line) {
      while (cells[r]![c] !== undefined) c++
      const rows = Math.min(span(cell, 'rowspan'), source.length - r)
      const cols = span(cell, 'colspan')
      for (let y = r; y < r + rows; y++) for (let x = c; x < c + cols; x++) cells[y]![x] ??= null
      cells[r]![c] = cell
      if (rows > 1 || cols > 1) merges.push({ row: r, col: c, rows, cols })
      c += cols
    }
  })
  const cols = Math.max(0, ...cells.map((row) => row.length))
  const full = cells.map((row) => Array.from({ length: cols }, (_, c) => row[c] ?? null))
  const isHead = (cell: Element | null) => cell === null || cell.tagName === 'th'
  const headerRows = full.findIndex((row) => !row.every(isHead) || row.every((c) => c === null))
  const body = headerRows < 0 ? [] : full.slice(headerRows)

  const declared = childElements(table)
    .flatMap((c) => (c.tagName === 'colgroup' ? childElements(c) : c.tagName === 'col' ? [c] : []))
    .flatMap((col) => Array<number>(span(col, 'span')).fill(widthOf(col)))
  const first = full[0]?.map((cell) => (cell && span(cell, 'colspan') === 1 ? widthOf(cell) : 0)) ?? []
  const widths = Array.from({ length: cols }, (_, c) => declared[c] || first[c] || 0)
  const known = widths.filter(Boolean)
  const rest = Math.max(80, Math.round((820 - known.reduce((a, b) => a + b, 0)) / (cols - known.length || 1)))
  return {
    rows: full.length, cols, cells: full, merges,
    widths: known.length ? widths.map((w) => Math.max(50, w || rest)) : null,
    headerRow: headerRows > 0 || headerRows < 0,
    headerColumn: body.length > 0 && cols > 1 && body.every((row) => row[0]?.tagName === 'th'),
    headerRows: headerRows < 0 ? 1 : headerRows,
  }
}

const textOf = (cell: Element | null) => (cell ? textContent(cell).replace(/\s+/g, ' ').trim() : '')
const linkOf = (cell: Element | null): string | undefined => {
  if (!cell) return undefined
  const [only] = childElements(cell)
  const href = only?.tagName === 'a' && textOf(only) === textOf(cell) ? attr(only, 'href') : only?.tagName === 'p' ? linkOf(only) : undefined
  return href && /^https?:\/\//.test(href) ? href : undefined
}

/** 1,234.5 → 1234.5；不是数字时返回 null。前导 0 的编号保留为文字 */
export function toNumber(text: string): number | null {
  const plain = text.replace(/,/g, '').replace(/^[¥$€£￥]\s*/, '')
  return /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(plain) && plain.replace(/\D/g, '').length <= 15 ? Number(plain) : null
}

const ALIGN: Record<string, number> = { left: 0, center: 1, right: 2 }

export function readSheet(grid: Grid, report: Report): SheetData {
  if (grid.cols > 100) report(`电子表格最多 100 列，这里有 ${grid.cols} 列`, undefined, 'error')
  if (grid.rows > 5000) report(`电子表格最多 5000 行，这里有 ${grid.rows} 行`, undefined, 'error')
  const rows = grid.cells.map((line) =>
    line.map((cell): SheetCell => {
      const text = textOf(cell)
      const link = linkOf(cell)
      const align = ALIGN[(cell && attr(cell, 'align')) || '']
      const number = /^[-\d,.]+$/.test(text) ? toNumber(text) : null
      const value = text.startsWith('=') ? { type: 'formula' as const, text } : link ? { type: 'url' as const, text, link } : (number ?? text)
      return { text, value, ...(align === undefined ? {} : { align }) }
    }),
  )
  return { rows, headerRows: grid.headerRow ? grid.headerRows : 0, merges: grid.merges, widths: grid.widths ?? [] }
}

const FIELD_KINDS: FieldKind[] = ['text', 'number', 'select', 'multi-select', 'date', 'checkbox', 'url', 'phone', 'email', 'progress', 'currency', 'rating']
/** 索引列（第一列）只支持这些类型 */
const PRIMARY_KINDS: FieldKind[] = ['text', 'number', 'date', 'url', 'phone']
const CURRENCIES: Record<string, string> = { '¥': 'CNY', '￥': 'CNY', $: 'USD', '€': 'EUR', '£': 'GBP' }

export function readBase(grid: Grid, timeZone: string, report: Report): BaseData {
  if (!grid.headerRow) report('多维表格的第一行必须是字段名', '第一行用 <th type="...">字段名</th>', 'error')
  if (grid.merges.length) report('多维表格不能合并单元格', undefined, 'error')
  const [head = [], ...body] = grid.cells
  const names = new Set<string>()
  const fields = head.map((cell, c) => {
    const name = textOf(cell) || `字段 ${c + 1}`
    if (names.has(name)) report(`多维表格的字段名重复：${name}`, undefined, 'error')
    names.add(name)
    const type = (cell && attr(cell, 'type')) || 'text'
    let kind = FIELD_KINDS.find((k) => k === type)
    if (!kind) report(`多维表格没有字段类型「${type}」，按 text 处理`, `可用：${FIELD_KINDS.join('、')}`)
    kind ??= 'text'
    if (c === 0 && !PRIMARY_KINDS.includes(kind)) {
      report(`多维表格第一列不能是 ${kind}，按 text 处理`, `第一列可用：${PRIMARY_KINDS.join('、')}`)
      kind = 'text'
    }
    const currency = kind === 'currency' ? ((cell && attr(cell, 'currency')) ?? CURRENCIES[textOf(body[0]?.[c] ?? null)[0] ?? ''] ?? 'CNY') : undefined
    return { name, kind, ...(currency ? { currency } : {}) }
  })
  const records = body.map((line) => fields.map((f, c) => fieldValue(line[c] ?? null, f.kind, f.name, timeZone, report)))
  return { fields, records }
}

function fieldValue(cell: Element | null, kind: FieldKind, field: string, timeZone: string, report: Report): FieldValue {
  const text = textOf(cell)
  if (kind === 'checkbox') return /^(true|是|✓|✔|✅|☑|1|yes)$/i.test(text) || Boolean(cell && childElements(cell).some((c) => c.tagName === 'input' && attr(c, 'checked') !== undefined))
  if (!text) return null
  const invalid = (expected: string) => {
    report(`多维表格「${field}」列有无法识别的值，已留空：${text.slice(0, 30)}`, expected)
    return null
  }
  switch (kind) {
    case 'number': case 'currency':
      return toNumber(text) ?? invalid('只写数字，例如 1200 或 1,200.5')
    case 'progress': {
      const n = toNumber(text.replace(/%$/, ''))
      return n === null ? invalid('写成 60% 或 0.6') : text.endsWith('%') ? n / 100 : n
    }
    case 'rating': {
      const n = toNumber(text) ?? ([...text].filter((c) => c === '★' || c === '⭐').length || null)
      return n === null || n > 5 ? invalid('写 1 到 5') : n
    }
    case 'date': {
      const { ms } = parseTime(text, timeZone)
      return Number.isNaN(ms) ? invalid('写成 2026-12-31 或 2026-12-31 18:00') : ms
    }
    case 'multi-select':
      return [...new Set(text.split(/[,，、]/).map((s) => s.trim()).filter(Boolean))]
    case 'url':
      return { text, link: linkOf(cell) ?? text }
    default:
      return text
  }
}
