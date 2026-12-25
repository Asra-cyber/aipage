import { toNumber } from './tables.ts'

/** 一份表格数据：第一行是列名 */
export interface DataTable {
  columns: string[]
  rows: string[][]
}

/** 数据文件和正文一起读进内存，太大时应该先汇总 */
export const MAX_DATA_BYTES = 2 * 1024 * 1024

export const isDataRef = (ref: string) => /\.(csv|tsv|json|txt)$/i.test(ref.split(/[?#]/)[0]!)

/** 读 CSV、TSV，或对象数组形式的 JSON。读不懂时抛出能直接给用户看的说明 */
export function readData(text: string): DataTable {
  const body = text.replace(/^\ufeff/, '').trim()
  if (!body) throw new Error('数据是空的')
  if (/^[[{]/.test(body)) return readJson(body)
  const first = body.split(/\r?\n/, 1)[0]!
  const mark = first.includes('\t') ? '\t' : first.includes(',') ? ',' : first.includes(';') ? ';' : first.includes('，') ? '，' : ','
  const rows = splitRows(body, mark).filter((row) => row.some(Boolean))
  const [columns = [], ...rest] = rows
  if (!rest.length) throw new Error('数据只有一行，第一行应该是列名，后面才是数据')
  return { columns, rows: rest.map((row) => columns.map((_, i) => row[i] ?? '')) }
}

function readJson(body: string): DataTable {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    throw new Error('JSON 格式不正确')
  }
  if (!Array.isArray(value) || !value.length || !value.every((v) => v && typeof v === 'object' && !Array.isArray(v))) throw new Error('JSON 要写成对象的数组，例如 [{"月份":"一月","收入":120}]')
  const columns = [...new Set(value.flatMap((v) => Object.keys(v as object)))]
  return { columns, rows: value.map((v) => columns.map((c) => String((v as Record<string, unknown>)[c] ?? ''))) }
}

/** 引号里可以有分隔符和换行，两个引号表示一个引号 */
function splitRows(text: string, mark: string): string[][] {
  const rows: string[][] = [[]]
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') cell += text[i++]
      else quoted = false
    } else if (c === '"' && !cell.trim()) {
      cell = ''
      quoted = true
    } else if (c === mark || c === '\n') {
      rows.at(-1)!.push(cell.trim())
      cell = ''
      if (c === '\n') rows.push([])
    } else if (c !== '\r') cell += c
  }
  rows.at(-1)!.push(cell.trim())
  return rows
}

/** 120、1,200.5、38%、¥42 都能读，% 会单独记下 */
export function readNumber(text: string): { value: number; percent: boolean } | null {
  const plain = text.trim()
  const percent = /[%％]$/.test(plain)
  const value = toNumber(plain.replace(/[%％]$/, '').replace(/^\+/, '').replace(/^−/, '-'))
  return value === null ? null : { value, percent }
}
