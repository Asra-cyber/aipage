import type { Block, TextBody, TocItem } from './types.ts'
import { Type } from './types.ts'

export const plainText = (body: TextBody | undefined): string =>
  (body?.elements ?? [])
    .map((e) => {
      if (e.text_run) return e.text_run.content
      if (e.mention_user) return `@${e.mention_user.name}`
      if (e.reminder) return formatDate(e.reminder.expire_time, e.reminder.is_whole_day ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm', 'Asia/Shanghai')
      return e.mention_doc?.title ?? e.equation?.content ?? ''
    })
    .join('')

/** 中文按字计，其他文字按词计 */
export function countWords(text: string): number {
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0
  const words = text.replace(/\p{Script=Han}/gu, ' ').match(/[\p{L}\p{N}]+/gu)?.length ?? 0
  return han + words
}

/** 按阅读顺序遍历 */
export function* walk(blocks: Map<string, Block>, ids: string[]): Generator<Block> {
  for (const id of ids) {
    const block = blocks.get(id)!
    yield block
    yield* walk(blocks, block.children)
  }
}

export function documentText(blocks: Map<string, Block>, roots: string[]): string {
  const out: string[] = []
  for (const b of walk(blocks, roots)) {
    if (b.text) out.push(plainText(b.text))
    for (const row of b.local.sheet?.rows ?? []) out.push(row.map((c) => c.text).join(' '))
    for (const row of b.local.base?.records ?? []) out.push(row.filter((v) => typeof v === 'string').join(' '))
  }
  return out.filter(Boolean).join('\n')
}

export const isHeading = (type: number) => type >= Type.Heading1 && type <= Type.Heading9

export const headingId = (b: Block) => b.local.anchor ?? b.block_id

export function tocOf(blocks: Map<string, Block>, roots: string[]): TocItem[] {
  return [...walk(blocks, roots)]
    .filter((b) => isHeading(b.block_type))
    .map((b) => ({ id: headingId(b), level: b.block_type - 2, text: plainText(b.text).trim() }))
    .filter((t) => t.text)
}

export function formatDate(ms: number, pattern: string, timeZone: string): string {
  if (!Number.isFinite(ms)) return ''
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    })
      .formatToParts(ms)
      .map((p) => [p.type, p.value]),
  )
  const tokens: Record<string, string | undefined> = {
    yyyy: parts.year, MM: parts.month, dd: parts.day, HH: parts.hour, mm: parts.minute,
  }
  return pattern.replace(/yyyy|MM|dd|HH|mm/g, (t) => tokens[t] ?? t)
}

/** 没写时区的时间按指定时区理解。无法识别时返回 NaN */
export function parseTime(value: string, timeZone: string): { ms: number; wholeDay: boolean } {
  const [, y, m, d, hh, mm, zone] = value.trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/) ?? []
  if (!y) return { ms: Number.NaN, wholeDay: false }
  const wall = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh ?? 0), Number(mm ?? 0))
  if (new Date(wall).getUTCDate() !== Number(d)) return { ms: Number.NaN, wholeDay: false }
  if (zone) {
    const [, sign, zh, zm] = zone.match(/([+-])(\d{2}):?(\d{2})/) ?? ['', '+', '0', '0']
    return { ms: wall - (sign === '-' ? -1 : 1) * (Number(zh) * 60 + Number(zm)) * 60_000, wholeDay: false }
  }
  const shown = Date.parse(`${formatDate(wall, 'yyyy-MM-dd', timeZone)}T${formatDate(wall, 'HH:mm', timeZone)}:00Z`)
  return { ms: wall - (shown - wall), wholeDay: hh === undefined }
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}
