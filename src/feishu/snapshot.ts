import { createHash } from 'node:crypto'
import { safeDecode } from '../format/source.ts'
import { plainText } from '../format/text.ts'
import type { Block, BodyStyle, CloudDoc, Merge, TextElement } from '../format/types.ts'
import { TEXT_KEYS, Type } from '../format/types.ts'
import type { RemoteBlock } from './api.ts'

export interface TableShape {
  rows: number
  cols: number
  widths: number[]
  header_row: boolean
  header_column: boolean
  merges: Merge[]
}

/** 已经写进飞书文档的一块 */
export interface Node {
  /** 飞书里的块 ID。附件是外层视图块的 */
  id: string
  type: number
  /** 源稿内容的摘要，不含子块。为空表示不知道当时写的是什么 */
  sig: string
  /** 飞书那边写完时的摘要。以后变了，说明有人在飞书里改过 */
  print: string
  text: string
  style?: BodyStyle
  table?: TableShape
  /** 文内链接当时指向的块 */
  links?: Record<string, string>
  /** 电子表格、多维表格写完时的内容摘要 */
  data?: string
  /** 源稿改了，但用户选择保留飞书的内容：记下被放弃的那一版，不再重复询问 */
  skip?: string
  kids: Node[]
}

export interface Snapshot {
  title: string
  cover: string
  roots: Node[]
  /** 上次更新中断时多写进去的块，下次先删掉 */
  strays?: string[]
}

export const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value) ?? '').digest('base64url').slice(0, 22)

export const deepOf = (n: Node): string => n.skip ?? hash([n.sig, n.kids.map(deepOf)])

// ───────────────────────── 源稿 ─────────────────────────

/** 源稿里的一块 */
export interface Draft {
  id: string
  block: Block
  sig: string
  /** 连同子块一起的摘要 */
  deep: string
  text: string
  kids: Draft[]
}

export function draftsOf(doc: CloudDoc, fileKey: (ref: string) => string): Draft[] {
  const visit = (id: string): Draft => {
    const block = doc.blocks.get(id)!
    const kids = block.children.map(visit)
    const { block_id, children, local, grid_column, ...wire } = block
    const { src, svg, diagram, width, sheet, base, merges } = local
    const sig = hash([wire, src && fileKey(src), (svg || diagram) && [svg, diagram, doc.palette], width, sheet, base, merges, block.grid && kids.map((k) => k.block.grid_column)])
    return { id, block, sig, deep: hash([sig, kids.map((k) => k.deep)]), text: textOf(block, kids), kids }
  }
  return doc.roots.map(visit)
}

function textOf(b: Block, kids: Draft[]): string {
  if (b.text) return plainText(b.text)
  const { diagram, svg, src, sheet, base } = b.local
  if (sheet) return sheet.rows.map((r) => r.map((c) => c.text).join(' ')).join('\n')
  if (base) return [base.fields.map((f) => f.name).join(' '), ...base.records.map((r) => r.map((v) => (typeof v === 'object' && v && 'text' in v ? v.text : String(v ?? ''))).join(' '))].join('\n')
  return diagram?.code ?? svg ?? src ?? b.iframe?.component.url ?? kids.map((k) => k.text).join('\n')
}

export const shapeOf = (b: Block): TableShape => {
  const p = b.table!.property
  return { rows: p.row_size, cols: p.column_size, widths: p.column_width, header_row: p.header_row, header_column: p.header_column, merges: b.local.merges ?? [] }
}

// ───────────────────────── 飞书 ─────────────────────────

type Loose = Record<string, any>

/** 去掉默认值、评论和会自己变的字段，同样的内容得到同样的结果。加一条评论会把一段文字拆成几截，这里拼回去 */
export function canonical(elements: Loose[]): unknown[] {
  const out: [string, unknown, unknown][] = []
  for (const element of elements) {
    const found = Object.entries(element).find(([, v]) => v && typeof v === 'object')
    if (!found) continue
    const [kind, { text_element_style: style, ...body }] = found as [string, Loose]
    const look = Object.entries(style ?? {})
      .filter(([k, v]) => k !== 'comment_ids' && v !== false && v !== null && v !== undefined)
      .map(([k, v]) => [k, k === 'link' ? linkOf((v as { url: string }).url) : v])
      .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1))
    if (kind === 'text_run') {
      if (!body.content) continue
      const last = out.at(-1)
      if (last?.[0] === kind && JSON.stringify(last[2]) === JSON.stringify(look)) last[1] = `${last[1]}${body.content}`
      else out.push([kind, body.content, look])
    } else if (kind === 'mention_doc') out.push([kind, body.token, look])
    else if (kind === 'mention_user') out.push([kind, body.user_id, look])
    else if (kind === 'reminder') out.push([kind, [String(body.expire_time), Boolean(body.is_whole_day)], look])
    else if (kind === 'equation') out.push([kind, String(body.content).trim(), look])
    else out.push([kind, body, look])
  }
  return out
}

/** 文内链接的地址里带着标题的块 ID，换一篇或重建标题后会变，不参与比较 */
const linkOf = (url: string) => {
  const plain = safeDecode(url)
  return /^#|\/docx\/\w+#/.test(plain) ? '#' : plain
}

/** 折叠状态任何人点一下都会变，编号会跟着上一条自动变，都不算修改 */
const styleOf = (style: Loose | undefined): BodyStyle =>
  Object.fromEntries(Object.entries(style ?? {}).filter(([k, v]) => k !== 'folded' && k !== 'sequence' && v !== false && !(k === 'align' && v === 1)).sort(([a], [b]) => (a < b ? -1 : 1)))

/** 飞书文档现在的样子 */
export class Remote {
  private readonly map: Map<string, RemoteBlock>

  constructor(blocks: RemoteBlock[]) {
    this.map = new Map(blocks.map((b) => [b.block_id, b]))
  }

  has = (id: string) => this.map.has(id)
  get = (id: string) => this.map.get(id)
  ids = () => [...this.map.keys()]

  /** 附件外面包着一层视图块，当成一块处理 */
  kids(id: string): string[] {
    const b = this.map.get(id)
    return b && b.block_type !== Type.View ? (b.children ?? []) : []
  }

  type(id: string): number {
    const type = this.map.get(id)?.block_type ?? 0
    return type === Type.View ? Type.File : type
  }

  elements(id: string): Loose[] {
    const b = this.map.get(id) as Loose | undefined
    return b?.[b.block_type === Type.Page ? 'page' : TEXT_KEYS[b.block_type]!]?.elements ?? []
  }

  style(id: string): BodyStyle {
    const b = this.map.get(id) as Loose | undefined
    return styleOf(b?.[TEXT_KEYS[b.block_type]!]?.style)
  }

  text(id: string): string {
    const b = this.map.get(id)
    if (!b) return ''
    if (b.block_type === Type.Page || TEXT_KEYS[b.block_type]) {
      return this.elements(id).map((e) => e.text_run?.content ?? e.equation?.content ?? e.mention_doc?.title ?? '').join('')
    }
    return this.kids(id).map((k) => this.text(k)).filter(Boolean).join('\n')
  }

  /** 这一块自己的摘要，不含子块 */
  print(id: string): string {
    const b = this.map.get(id) as Loose | undefined
    if (!b) return ''
    if (TEXT_KEYS[b.block_type]) return hash([b.block_type, canonical(this.elements(id)), this.style(id)])
    if (b.block_type === Type.Table) {
      // 列宽可以随手拖动，不算修改
      const { column_width, merge_info, ...rest } = b.table.property
      const merged = ((merge_info ?? []) as { row_span: number; col_span: number }[]).flatMap((m, i) => (m.row_span > 1 || m.col_span > 1 ? [[i, m.row_span, m.col_span]] : []))
      return hash([b.block_type, Object.entries(rest).filter(([, v]) => v !== false).sort(([x], [y]) => (x < y ? -1 : 1)), merged])
    }
    const { block_id, parent_id, children, comment_ids, ...own } = b
    return hash([own, b.block_type === Type.View ? (children ?? []).map((k: string) => this.print(k)) : 0])
  }

  shape(id: string): TableShape {
    const p = (this.map.get(id) as Loose).table.property
    return { rows: p.row_size, cols: p.column_size, widths: p.column_width ?? [], header_row: Boolean(p.header_row), header_column: Boolean(p.header_column), merges: [] }
  }

  /** 这一块和它里面所有的评论 */
  comments(id: string, out = new Set<string>()): Set<string> {
    const b = this.map.get(id)
    for (const c of b?.comment_ids ?? []) out.add(c)
    for (const e of this.elementsIfText(id)) for (const c of commentsOf(e)) out.add(c)
    for (const k of b?.children ?? []) this.comments(k, out)
    return out
  }

  private elementsIfText = (id: string) => (TEXT_KEYS[this.map.get(id)?.block_type ?? 0] ? this.elements(id) : [])
}

export const commentsOf = (element: Loose): string[] => Object.values(element).find((v) => v && typeof v === 'object')?.text_element_style?.comment_ids ?? []

/** 升级前发布的文档没有留下记录，把飞书里现在的内容当作上次发布的 */
export function adopt(remote: Remote, id: string): Node {
  const type = remote.type(id)
  return {
    id, type, sig: '', print: remote.print(id), text: remote.text(id), style: remote.style(id),
    ...(type === Type.Table ? { table: remote.shape(id) } : {}),
    kids: remote.kids(id).map((k) => adopt(remote, k)),
  }
}

/** 源稿的这一块和飞书里的是不是一样。图片、画板和表格数据看不出来，返回 false */
export function equals(draft: Draft, wire: TextElement[], remote: Remote, id: string): boolean {
  const { block } = draft
  const b = remote.get(id) as Loose | undefined
  if (!b || remote.type(id) !== block.block_type) return false
  if (block.text) return JSON.stringify([canonical(wire as Loose[]), styleOf(block.text.style as Loose)]) === JSON.stringify([canonical(remote.elements(id)), remote.style(id)])
  switch (block.block_type) {
    case Type.Divider: case Type.QuoteContainer: case Type.TableCell: case Type.GridColumn: return true
    case Type.Callout: return Object.entries(block.callout!).every(([k, v]) => b.callout?.[k] === v)
    case Type.Iframe: return safeDecode(b.iframe?.component?.url ?? '') === block.iframe!.component.url
    case Type.ChatCard: return b.chat_card?.chat_id === block.chat_card!.chat_id
    case Type.Grid: return JSON.stringify(draft.kids.map((k) => k.block.grid_column!.width_ratio)) === JSON.stringify(remote.kids(id).map((k) => (remote.get(k) as Loose).grid_column?.width_ratio))
    case Type.Table: {
      const [mine, theirs] = [shapeOf(block), remote.shape(id)]
      return !mine.merges.length && mine.rows === theirs.rows && mine.cols === theirs.cols && mine.header_row === theirs.header_row && mine.header_column === theirs.header_column
    }
  }
  return false
}
