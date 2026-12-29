import { common, pairUp } from '../lib/align.ts'
import type { BodyStyle, TextElement } from '../format/types.ts'
import { Type } from '../format/types.ts'
import type { FeishuApi } from './api.ts'
import { anchorsOf, type PublishInput, type PublishResult, splitToken, Writer } from './publish.ts'
import { adopt, commentsOf, deepOf, type Draft, draftsOf, equals, hash, type Node, Remote, shapeOf, type Snapshot, type TableShape } from './snapshot.ts'

export type { Snapshot } from './snapshot.ts'

/** 同一处两边都改过时用哪一边：这里的，还是飞书的 */
export type Side = 'here' | 'feishu'
export interface Choices {
  all?: Side
  each?: Record<string, Side>
}

export interface Conflict {
  /** 飞书里的块 ID，选择时用它指明是哪一处 */
  id: string
  line: number
  /** 这里的内容；这里删掉了则为空 */
  here: string
  /** 飞书里的内容；那边删掉了则为空 */
  there: string
  /** edited：飞书里改过；removed：飞书里删掉了；unsure：没有记录，不知道有没有人改过 */
  why: 'edited' | 'removed' | 'unsure'
  choice?: Side
}

export interface Summary {
  edited: number
  added: number
  removed: number
  /** 会随着删掉的内容一起消失的评论 */
  comments: number
  /** 飞书里的修改，这次不会动 */
  kept: { how: 'edited' | 'removed' | 'added'; text: string }[]
  conflicts: Conflict[]
}

interface List {
  parent: string
  items: Item[]
  drop: Node[]
}
interface Lines {
  /** 增删的是行还是列；都没有增删时为空 */
  axis?: 'row' | 'col'
  lines: { old?: number; now: number }[]
  drop: number[]
  cells: { node: Node; draft: Draft; list: List }[]
  props: object[]
}
type Own = { kind: 'text'; fields: number[] } | { kind: 'image' } | { kind: 'ratio' }
interface Edit {
  act: 'edit'
  node: Node
  draft: Draft
  own?: Own
  /** 飞书的内容和这里已经一样，或用户选了保留飞书的 */
  settled?: 'same' | 'refused'
  list?: List
  table?: Lines
  columns?: { node: Node; draft: Draft; list: List }[]
}
type Item = { act: 'put'; draft: Draft } | { act: 'stay'; node: Node; draft: Draft; skip?: boolean } | Edit

export interface Plan {
  summary: Summary
  /** 还有没选用哪一边的地方，不能执行 */
  blocked: boolean
  run: () => Promise<PublishResult>
}

/** 更新到一半中断。snapshot 是已经完成的部分，下次从这里接着做 */
export class Interrupted extends Error {
  readonly snapshot: Snapshot | undefined
  /** 旧内容已经删掉一部分，又没能记下现在的样子，下次只能整篇重写 */
  readonly broken: boolean
  constructor(cause: unknown, snapshot: Snapshot | undefined, broken: boolean) {
    super((cause as Error).message, { cause })
    this.snapshot = snapshot
    this.broken = broken
  }
}

const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i)
const chunk = <T>(list: T[], size: number): T[][] => range(0, Math.ceil(list.length / size)).map((i) => list.slice(i * size, (i + 1) * size))
const isData = (type: number) => type === Type.Sheet || type === Type.Bitable

/** 表格现在的内容摘要。读不到时为 undefined，之后更新它会先问用户 */
async function dataOf(api: FeishuApi, remote: Remote, id: string): Promise<string | undefined> {
  const b = remote.get(id)
  try {
    if (b?.sheet?.token) return hash(await api.sheetValues(...splitToken(b.sheet.token)))
    if (b?.bitable?.token) return hash(await api.baseContent(...splitToken(b.bitable.token)))
  } catch {
    // 没有读取权限等
  }
  return undefined
}

/** 刚写进去的块，记下两边的样子 */
async function record(writer: Writer, remote: Remote, draft: Draft): Promise<Node> {
  const id = writer.ids.get(writer.slot(draft.id))!
  const { block_type: type, text } = draft.block
  const kids: Node[] = []
  for (const k of draft.kids) kids.push(await record(writer, remote, k))
  return {
    // 没写成功的内容，下次还要再试
    id, type, sig: writer.failed.has(draft.id) ? 'failed' : draft.sig, print: remote.print(id), text: draft.text, kids,
    ...(text?.style ? { style: text.style } : {}),
    ...(type === Type.Table ? { table: shapeOf(draft.block) } : {}),
    ...linksOf(writer, draft),
    ...(isData(type) ? { data: await dataOf(writer.input.api, remote, id) } : {}),
  }
}

const linksOf = (writer: Writer, { block }: Draft): { links?: Record<string, string> } => {
  const anchors = block.text ? anchorsOf(block.text) : []
  return anchors.length ? { links: Object.fromEntries(anchors.map((a) => [a, writer.headingId(a) ?? ''])) } : {}
}

const coverKey = ({ doc, fileKey }: PublishInput) => (doc.cover ? hash(fileKey(doc.cover)) : '')

/** 第一次发布后留下记录。文档已经写好，这里失败不影响结果 */
export async function firstSnapshot(input: PublishInput, writer: Writer): Promise<Snapshot | undefined> {
  try {
    const remote = new Remote(await input.api.blocks(writer.docId))
    const roots: Node[] = []
    for (const d of draftsOf(input.doc, input.fileKey)) roots.push(await record(writer, remote, d))
    return { title: input.doc.title, cover: coverKey(input), roots }
  } catch (err) {
    console.error('[publish] 没能记下写入的内容，下次更新时会按内容比对：', (err as Error).message)
    return undefined
  }
}

// ───────────────────────── 评论 ─────────────────────────

/** 文字改了以后，评论挪到对应的文字上。commented 是飞书里现在的内容 */
export function carryComments(next: TextElement[], commented: Record<string, any>[]): TextElement[] {
  const old: string[] = []
  const spans = new Map<string, [number, number]>()
  const charsOf = (e: Record<string, any>) => (e.text_run ? [...String(e.text_run.content)] : ['\ufffc'])
  for (const e of commented) {
    const start = old.length
    old.push(...charsOf(e))
    for (const id of commentsOf(e)) spans.set(id, [spans.get(id)?.[0] ?? start, old.length])
  }
  if (!spans.size) return next
  const now = next.flatMap(charsOf)
  if (!now.length) return next
  const pairs = common(old, now)
  const places = [...spans].map(([id, [from, to]]) => {
    const inside = pairs.filter(([i]) => i >= from && i < to)
    if (inside.length) return { id, from: inside[0]![1], to: inside.at(-1)![1] + 1 }
    // 评论的那几个字全改了：落在前后没变的内容之间，那里正是改写后的文字
    const before = pairs.filter(([i]) => i < from).at(-1)?.[1] ?? -1
    const after = pairs.find(([i]) => i >= to)?.[1] ?? now.length
    return after - before > 1 ? { id, from: before + 1, to: after } : { id, from: Math.max(0, before), to: Math.max(0, before) + 1 }
  })
  const cuts = new Set(places.flatMap((p) => [p.from, p.to]))
  let at = 0
  return next.flatMap((element) => {
    const chars = charsOf(element)
    const start = at
    at += chars.length
    const kind = Object.keys(element)[0] as keyof TextElement
    const body = element[kind] as Record<string, any>
    const withComments = (from: number, extra: object) => {
      const ids = places.filter((p) => p.from <= from && from < p.to).map((p) => p.id)
      return { [kind]: { ...body, ...extra, ...(ids.length ? { text_element_style: { ...body.text_element_style, comment_ids: ids } } : {}) } } as TextElement
    }
    if (!element.text_run || !chars.length) return [withComments(start, {})]
    const stops = [start, ...range(start + 1, at).filter((i) => cuts.has(i)), at]
    return stops.slice(0, -1).map((from, i) => withComments(from, { content: chars.slice(from - start, stops[i + 1]! - start).join('') }))
  })
}

// ───────────────────────── 计划 ─────────────────────────

const STYLE_FIELDS: Partial<Record<keyof BodyStyle, number>> = { align: 1, done: 2, folded: 3, language: 4, wrap: 5, background_color: 6, indentation_level: 7 }
const DEFAULTS: BodyStyle = { align: 1, done: false, folded: false, wrap: false }

/** 要改哪几项样式。接口做不到的（去掉底色、改编号）返回 undefined，需要换掉整块 */
function styleFields(old: BodyStyle = {}, next: BodyStyle = {}, hasKids: boolean): number[] | undefined {
  const out: number[] = []
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)]) as Set<keyof BodyStyle>) {
    const [was, now] = [old[key] ?? DEFAULTS[key], next[key] ?? DEFAULTS[key]]
    if (was === now) continue
    if (now === undefined || !STYLE_FIELDS[key]) return undefined
    // 没有子块的内容不能折叠
    if (key !== 'folded' || hasKids) out.push(STYLE_FIELDS[key])
  }
  return out
}

const snippet = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 120)

class Planner {
  readonly summary: Summary = { edited: 0, added: 0, removed: 0, comments: 0, kept: [], conflicts: [] }
  private readonly writer: Writer
  private readonly remote: Remote
  private readonly known: Set<string>
  /** 没有上次的记录，飞书现在的内容就是起点 */
  private readonly adopted: boolean
  /** 上次写完之后，飞书那边确定没有人动过 */
  private readonly trust: boolean
  private readonly choices: Choices
  /** 源稿里没变、飞书里对应的块 */
  readonly nodes = new Map<string, Node>()

  constructor(writer: Writer, remote: Remote, known: Set<string>, how: { adopted: boolean; trust: boolean; choices: Choices }) {
    this.writer = writer
    this.remote = remote
    this.known = known
    this.adopted = how.adopted
    this.trust = how.trust
    this.choices = how.choices
  }

  async list(parent: string, old: Node[], next: Draft[]): Promise<List> {
    // 没有记录时不知道当时写的是什么，只能按文字找
    const unit = (type: number, deep: string, text: string) => ({ kind: String(type), text, key: this.adopted ? `${type}:${text.replace(/\s+/g, '')}` : deep })
    const pairs = pairUp(old.map((n) => unit(n.type, deepOf(n), n.text)), next.map((d) => unit(d.block.block_type, d.deep, d.text)))
    const out: List = { parent, items: [], drop: [] }
    let [x, y] = [0, 0]
    for (const [i, j] of [...pairs, [old.length, next.length] as const]) {
      for (; x < i; x++) await this.remove(old[x]!, out.drop)
      for (; y < j; y++) {
        out.items.push({ act: 'put', draft: next[y]! })
        this.summary.added++
      }
      if (i < old.length) out.items.push(await this.settle(old[i]!, next[j]!, out.drop))
      ;[x, y] = [i + 1, j + 1]
    }
    for (const id of this.remote.kids(parent)) if (!this.known.has(id)) this.keep('added', this.remote.text(id))
    return out
  }

  private keep(how: Summary['kept'][number]['how'], text: string) {
    this.summary.kept.push({ how, text: snippet(text) })
  }

  /** 问用户用哪一边。还没选时先当作保留飞书的，计划不会执行 */
  private ask(id: string, line: number, here: string, there: string, why: Conflict['why']): Side {
    const choice = this.choices.each?.[id] ?? this.choices.all
    this.summary.conflicts.push({ id, line, here: snippet(here), there: snippet(there), why, ...(choice ? { choice } : {}) })
    return choice ?? 'feishu'
  }

  private edited = (node: Node) => !this.trust || this.remote.print(node.id) !== node.print

  /** 这一块和里面的内容，有没有被人在飞书里改过 */
  private async touched(node: Node): Promise<boolean> {
    if (this.edited(node)) return true
    if (isData(node.type) && (node.data === undefined || node.data !== (await dataOf(this.writer.input.api, this.remote, node.id)))) return true
    const kids = this.remote.kids(node.id)
    if (kids.length !== node.kids.length || node.kids.some((k, i) => k.id !== kids[i])) return true
    for (const k of node.kids) if (await this.touched(k)) return true
    return false
  }

  private why = (): Conflict['why'] => (this.adopted ? 'unsure' : 'edited')

  /** 源稿里删掉的 */
  private async remove(node: Node, drop: Node[]) {
    if (!this.remote.has(node.id)) return
    const there = this.remote.text(node.id) || node.text
    if ((await this.touched(node)) && this.ask(node.id, 0, '', there, this.why()) !== 'here') return
    drop.push(node)
    this.summary.removed++
    this.summary.comments += this.remote.comments(node.id).size
  }

  /** 列出飞书里的修改，告诉用户没有动它们 */
  private describe(node: Node) {
    if (!this.remote.has(node.id)) return this.keep('removed', node.text)
    if (this.remote.print(node.id) !== node.print) this.keep('edited', this.remote.text(node.id) || node.text)
    const ids = new Set(node.kids.map((k) => k.id))
    for (const id of this.remote.kids(node.id)) if (!ids.has(id)) this.keep('added', this.remote.text(id))
    for (const k of node.kids) this.describe(k)
  }

  private bind(node: Node, draft: Draft) {
    this.writer.ids.set(draft.id, node.id)
    this.writer.ids.set(this.writer.slot(draft.id), node.id)
    this.nodes.set(draft.id, node)
  }
  private bindAll(node: Node, draft: Draft) {
    this.bind(node, draft)
    if (node.kids.length === draft.kids.length) node.kids.forEach((k, i) => this.bindAll(k, draft.kids[i]!))
  }

  /** 两边对应的一块：不动、改一部分，或整块换掉 */
  private async settle(node: Node, draft: Draft, drop: Node[]): Promise<Item> {
    const { line } = draft.block.local
    if (!this.adopted && deepOf(node) === draft.deep) {
      this.bindAll(node, draft)
      this.describe(node)
      return { act: 'stay', node, draft }
    }
    if (!this.remote.has(node.id)) {
      if (this.ask(node.id, line, draft.text, '', 'removed') !== 'here') return { act: 'stay', node, draft, skip: true }
      this.summary.added++
      return { act: 'put', draft }
    }

    const wire = draft.block.text ? this.writer.elements(draft.block.text, (anchor) => `#${anchor}`) : []
    const same = () => equals(draft, wire, this.remote, node.id)
    const table = draft.block.block_type === Type.Table ? await this.table(node, draft) : undefined
    const differs = node.sig ? node.sig !== draft.sig : !same()
    const own = differs && !table ? this.way(node, draft) : undefined

    if (own === 'replace' || table === 'replace') {
      if ((await this.touched(node)) && this.ask(node.id, line, draft.text, this.remote.text(node.id) || node.text, this.why()) !== 'here') {
        this.bind(node, draft)
        return { act: 'stay', node, draft, skip: true }
      }
      drop.push(node)
      this.summary.edited++
      this.summary.comments += this.remote.comments(node.id).size
      return { act: 'put', draft }
    }

    this.bind(node, draft)
    const item: Edit = { act: 'edit', node, draft }
    if (own) {
      if (same()) item.settled = 'same'
      else if (this.edited(node) && this.ask(node.id, line, draft.text, this.remote.text(node.id), this.why()) !== 'here') item.settled = 'refused'
      else {
        item.own = own
        this.summary.edited++
      }
    } else if (this.trust && this.remote.print(node.id) !== node.print) this.keep('edited', this.remote.text(node.id))
    if (table) item.table = table
    else if (draft.block.block_type === Type.Grid) {
      item.columns = []
      for (const [i, column] of node.kids.entries()) {
        this.bind(column, draft.kids[i]!)
        item.columns.push({ node: column, draft: draft.kids[i]!, list: await this.list(column.id, column.kids, draft.kids[i]!.kids) })
      }
    } else if (node.kids.length || draft.kids.length) item.list = await this.list(node.id, node.kids, draft.kids)
    return item
  }

  /** 自己的内容变了，能不能直接改；不能时要换掉整块 */
  private way(node: Node, draft: Draft): Own | 'replace' | undefined {
    const { block_type: type, text } = draft.block
    if (text) {
      const fields = styleFields(node.style, text.style, draft.kids.length > 0)
      return fields ? { kind: 'text', fields } : 'replace'
    }
    if (type === Type.Image) return { kind: 'image' }
    if (type === Type.Grid) return node.kids.length === draft.kids.length && node.kids.every((k) => this.remote.has(k.id)) ? { kind: 'ratio' } : 'replace'
    if (type === Type.QuoteContainer || type === Type.TableCell || type === Type.GridColumn) return undefined
    return 'replace'
  }

  /** 表格：形状没变时逐格更新，只增删行或只增删列时补上或删掉那几行，其他情况换掉整张 */
  private async table(node: Node, draft: Draft): Promise<Lines | 'replace'> {
    const [was, now] = [node.table!, shapeOf(draft.block)]
    const live = this.remote.shape(node.id)
    const merged = was.merges.length + now.merges.length > 0
    if (live.rows !== was.rows || live.cols !== was.cols || node.kids.some((k) => !this.remote.has(k.id))) return 'replace'
    if (merged && (JSON.stringify(was.merges) !== JSON.stringify(now.merges) || was.rows !== now.rows || was.cols !== now.cols)) return 'replace'
    if (this.adopted && now.merges.length) return 'replace'
    if (was.rows !== now.rows && was.cols !== now.cols) return 'replace'

    // 两边对应的第几行（列）
    const axis = was.rows !== now.rows ? 'row' : was.cols !== now.cols ? 'col' : undefined
    const line = <T>(cells: T[], shape: TableShape, i: number) => (axis === 'col' ? range(0, shape.rows).map((r) => cells[r * shape.cols + i]!) : cells.slice(i * shape.cols, (i + 1) * shape.cols))
    const count = (shape: TableShape) => (axis === 'col' ? shape.cols : shape.rows)
    const [old, next] = [range(0, count(was)).map((i) => line(node.kids, was, i)), range(0, count(now)).map((i) => line(draft.kids, now, i))]
    const key = (cells: { text: string }[], deep: string[]) => ({ kind: '', text: cells.map((c) => c.text).join('\n'), key: this.adopted ? cells.map((c) => c.text.replace(/\s+/g, '')).join('\n') : hash(deep) })
    const pairs = axis
      ? pairUp(old.map((cells) => key(cells, cells.map(deepOf))), next.map((cells) => key(cells, cells.map((c) => c.deep))))
      : old.map((_, i) => [i, i] as [number, number])
    const before = new Map(pairs.map(([i, j]) => [j, i]))
    const out: Lines = { ...(axis ? { axis } : {}), lines: next.map((_, j) => ({ now: j, ...(before.has(j) ? { old: before.get(j)! } : {}) })), drop: [], cells: [], props: [] }

    for (const [i, cells] of old.entries()) {
      if (pairs.some(([a]) => a === i)) continue
      let touched = false
      for (const c of cells) touched ||= await this.touched(c)
      if (touched && this.ask(cells[0]!.id, 0, '', cells.map((c) => this.remote.text(c.id)).join(' | '), this.why()) !== 'here') continue
      out.drop.push(i)
      this.summary.removed++
      for (const c of cells) this.summary.comments += this.remote.comments(c.id).size
    }
    this.summary.added += next.length - pairs.length
    for (const [i, j] of pairs) {
      for (const [k, cell] of old[i]!.entries()) {
        const target = next[j]![k]!
        this.bind(cell, target)
        out.cells.push({ node: cell, draft: target, list: await this.list(cell.id, cell.kids, target.kids) })
      }
    }
    for (const name of ['header_row', 'header_column'] as const) if (was[name] !== now[name]) out.props.push({ [name]: now[name] })
    // 新插入的列默认宽 100
    now.widths.forEach((width, c) => {
      const from = axis === 'col' ? before.get(c) : c
      if (width !== (from === undefined ? 100 : was.widths[from])) out.props.push({ column_index: c, column_width: Math.max(50, Math.round(width)) })
    })
    if (out.props.length && !axis) this.summary.edited++
    return out
  }
}

/** 比对源稿、上次写入的内容和飞书现在的内容，算出要改哪些地方。不写任何东西 */
export async function planSync(input: PublishInput, how: { docId: string; url: string; snapshot?: Snapshot; trust: boolean; choices: Choices }): Promise<Plan> {
  const { api, doc } = input
  const { docId, snapshot } = how
  const writer = new Writer(input, docId)
  const remote = new Remote(await api.blocks(docId))
  const strays = new Set(snapshot?.strays ?? [])
  const old = snapshot?.roots ?? remote.kids(docId).map((id) => adopt(remote, id))
  const known = new Set([...strays, ...function* walk(nodes: Node[]): Generator<string> {
    for (const n of nodes) {
      yield n.id
      yield* walk(n.kids)
    }
  }(old)])
  const planner = new Planner(writer, remote, known, { adopted: !snapshot, trust: snapshot ? true : how.trust, choices: how.choices })
  const drafts = draftsOf(doc, input.fileKey)
  const list = await planner.list(docId, old, drafts)

  const { summary } = planner
  const there = remote.text(docId)
  let title = there !== doc.title && doc.title !== snapshot?.title
  if (title && (snapshot ? there !== snapshot.title : !how.trust)) {
    const choice = how.choices.each?.[docId] ?? how.choices.all
    summary.conflicts.unshift({ id: docId, line: doc.titleLine, here: doc.title, there, why: snapshot ? 'edited' : 'unsure', ...(choice ? { choice } : {}) })
    title = choice === 'here'
  }
  if (title) summary.edited++
  const cover = snapshot ? snapshot.cover !== coverKey(input) : Boolean(doc.cover) || how.trust
  return {
    summary,
    blocked: summary.conflicts.some((c) => !c.choice),
    run: () => new Sync(input, writer, remote, planner.nodes, { list, drafts, title, cover, strays: [...strays], url: how.url, snapshot }).run(),
  }
}

// ───────────────────────── 执行 ─────────────────────────

interface Work {
  list: List
  drafts: Draft[]
  title: boolean
  cover: boolean
  strays: string[]
  url: string
  snapshot: Snapshot | undefined
}

/**
 * 顺序是：先写新内容，再改已有的，最后删旧的。
 * 前两步失败时撤掉新写的，飞书文档没有多余的内容；已经改好的文字不用撤，下次比对时会发现已经一样
 */
class Sync {
  private readonly input: PublishInput
  private readonly api: FeishuApi
  private readonly writer: Writer
  private readonly docId: string
  private readonly before: Remote
  private readonly nodes: Map<string, Node>
  private readonly work: Work
  /** 每个父块现在的子块，边写边更新，用来算位置 */
  private readonly live = new Map<string, string[]>()
  /** 每张表格现在的行（列），用第一格的 ID 表示；新插入的是 now */
  private readonly grids = new Map<string, { id?: string; now?: number }[]>()
  private readonly texts: { id: string; draft: Draft; fields: number[]; from: Record<string, any>[] }[] = []
  private url = ''

  constructor(input: PublishInput, writer: Writer, before: Remote, nodes: Map<string, Node>, work: Work) {
    this.input = input
    this.api = input.api
    this.writer = writer
    this.docId = writer.docId
    this.before = before
    this.nodes = nodes
    this.work = work
  }

  async run(): Promise<PublishResult> {
    const { onProgress } = this.input
    const done: Edit[] = []
    let deleting = false
    try {
      this.url = this.work.url || (await this.writer.url())
      onProgress('写入新增的内容', 8)
      const strays = new Set(this.work.strays)
      for (const id of strays) {
        // 外层也是多余的，删外层时一起删掉
        const parent = this.before.get(id)?.parent_id
        if (parent !== undefined && !strays.has(parent)) await this.drop(parent || this.docId, [id])
      }
      await this.addTo(this.work.list)
      await this.addLines()
      await this.writer.fill()
      await this.writer.linkHeadings(this.url)
      onProgress('更新修改的内容', 60)
      await this.change(done)
      onProgress('删掉旧内容', 88)
      deleting = true
      await this.clear(this.work.list)
      await this.finishTables()
      if (this.work.title) await this.api.setTitle(this.docId, this.input.doc.title)
      if (this.work.cover) await this.writer.cover()
    } catch (err) {
      const saved = deleting ? await this.snapshot().catch(() => undefined) : await this.retreat(done)
      throw new Interrupted(err, saved, deleting && !saved)
    }
    const { revision } = await this.api.document(this.docId)
    return { docId: this.docId, url: this.url, revision, notes: this.writer.notes, snapshot: await this.snapshot() }
  }

  private liveOf(parent: string): string[] {
    let list = this.live.get(parent)
    if (!list) this.live.set(parent, (list = [...this.before.kids(parent)]))
    return list
  }

  private *edits(list = this.work.list): Generator<Edit> {
    for (const item of list.items) {
      if (item.act !== 'edit') continue
      yield item
      for (const inner of listsOf(item)) yield* this.edits(inner)
    }
  }

  // ── 新增 ──

  private async addTo(list: List) {
    const live = this.liveOf(list.parent)
    let at = 0
    let run: Draft[] = []
    const flush = async () => {
      if (!run.length) return
      await this.writer.insert(list.parent, run.map((d) => d.id), at)
      live.splice(at, 0, ...run.map((d) => this.writer.ids.get(this.writer.slot(d.id))!))
      at += run.length
      run = []
    }
    for (const item of list.items) {
      if (item.act === 'put') {
        run.push(item.draft)
        continue
      }
      await flush()
      const i = live.indexOf(item.node.id)
      if (i >= 0) at = i + 1
      if (item.act === 'edit') for (const inner of listsOf(item)) await this.addTo(inner)
    }
    await flush()
  }

  /** 表格里插入新的行或列，再把内容写进新格子 */
  private async addLines() {
    const added: { table: Edit; lines: { now: number; at: number }[] }[] = []
    for (const table of this.edits()) {
      const plan = table.table
      if (!plan?.axis) continue
      const { axis } = plan
      const { rows, cols } = table.node.table!
      const first = (i: number) => table.node.kids[axis === 'row' ? i * cols : i]!.id
      const grid: { id?: string; now?: number }[] = range(0, axis === 'row' ? rows : cols).map((i) => ({ id: first(i) }))
      this.grids.set(table.node.id, grid)
      let at = 0
      for (const line of plan.lines) {
        if (line.old !== undefined) {
          at = grid.findIndex((g) => g.id === first(line.old!)) + 1
          continue
        }
        const index = at === grid.length ? -1 : at
        await this.api.updateBlocks(this.docId, [{ block_id: table.node.id, ...(axis === 'row' ? { insert_table_row: { row_index: index } } : { insert_table_column: { column_index: index } }) } as never])
        grid.splice(at++, 0, { now: line.now })
      }
      const lines = grid.flatMap((g, i) => (g.now === undefined ? [] : [{ now: g.now, at: i }]))
      if (lines.length) added.push({ table, lines })
    }
    if (!added.length) return

    const remote = new Remote(await this.api.blocks(this.docId))
    for (const { table, lines } of added) {
      const width = remote.shape(table.node.id).cols
      const cells = remote.kids(table.node.id)
      const now = shapeOf(table.draft.block)
      for (const { now: line, at } of lines) {
        const pairs = table.table!.axis === 'row'
          ? range(0, now.cols).map((c) => [cells[at * width + c]!, table.draft.kids[line * now.cols + c]!] as const)
          : range(0, now.rows).map((r) => [cells[r * width + at]!, table.draft.kids[r * now.cols + line]!] as const)
        for (const [id, cell] of pairs) await this.fillCell(id, remote.kids(id), cell)
      }
    }
  }

  /** 新格子里自带一个空段落。只有一段文字时直接写进去，否则写好内容再删掉它 */
  private async fillCell(id: string, blank: string[], cell: Draft) {
    this.writer.ids.set(cell.id, id)
    const [only, ...more] = cell.kids
    const fields = only && !more.length && only.block.block_type === Type.Text && !only.kids.length && blank.length === 1 ? styleFields({}, only.block.text!.style, false) : undefined
    if (only && fields) {
      this.writer.ids.set(only.id, blank[0]!)
      if (only.text || only.block.text!.elements.length) this.texts.push({ id: blank[0]!, draft: only, fields, from: [] })
      return
    }
    await this.writer.insert(id, cell.kids.map((k) => k.id), 0)
    await this.api.deleteChildren(this.docId, id, cell.kids.length, cell.kids.length + blank.length)
  }

  // ── 修改 ──

  private async change(done: Edit[]) {
    const edits = [...this.edits()].filter((e) => e.own)
    const text = edits.filter((e) => e.own!.kind === 'text')
    for (const e of text) this.texts.push({ id: e.node.id, draft: e.draft, fields: (e.own as { fields: number[] }).fields, from: this.before.elements(e.node.id) })
    this.relink(new Set(this.texts.map((t) => t.draft.id)))
    if (this.texts.length) {
      await this.writer.citing(this.texts.map((t) => t.draft.block), () => this.api.updateBlocks(this.docId, this.texts.map(({ id, draft, fields, from }) => {
        const elements = carryComments(this.writer.elements(draft.block.text!, this.writer.headingUrl(this.url)), from)
        return { block_id: id, ...(fields.length ? { update_text: { elements, style: { ...DEFAULTS, ...draft.block.text!.style }, fields } } : { update_text_elements: { elements } }) }
      })))
    }
    done.push(...text)
    for (const e of edits) {
      if (e.own!.kind === 'ratio') {
        await this.api.updateBlocks(this.docId, [{ block_id: e.node.id, update_grid_column_width_ratio: { width_ratios: e.draft.kids.map((k) => k.block.grid_column!.width_ratio) } } as never])
        done.push(e)
      } else if (e.own!.kind === 'image') {
        await this.writer.setImage(e.node.id, e.draft.block.local, e.draft.block.image!)
        done.push(e)
      }
    }
  }

  /** 标题重建后地址变了，指向它的文内链接要跟着改，即使那段文字没有变 */
  private relink(changed: Set<string>) {
    const visit = (d: Draft) => {
      const node = this.nodes.get(d.id)
      const anchors = d.block.text ? anchorsOf(d.block.text) : []
      if (node && anchors.length && !changed.has(d.id) && !this.writer.fresh.has(d.id) && this.before.print(node.id) === node.print) {
        if (anchors.some((a) => (node.links?.[a] ?? '') !== (this.writer.headingId(a) ?? ''))) this.texts.push({ id: node.id, draft: d, fields: [], from: this.before.elements(node.id) })
      }
      d.kids.forEach(visit)
    }
    this.work.drafts.forEach(visit)
  }

  // ── 删除 ──

  private async drop(parent: string, ids: string[]) {
    const live = this.liveOf(parent)
    const at = ids.map((id) => live.indexOf(id)).filter((i) => i >= 0).sort((a, b) => a - b)
    while (at.length) {
      const end = at.pop()! + 1
      let start = end - 1
      while (at.at(-1) === start - 1) start = at.pop()!
      await this.api.deleteChildren(this.docId, parent, start, end)
      live.splice(start, end - start)
    }
  }

  private async clear(list: List) {
    await this.drop(list.parent, list.drop.map((n) => n.id))
    for (const item of list.items) if (item.act === 'edit') for (const inner of listsOf(item)) await this.clear(inner)
  }

  private async finishTables() {
    const rounds: { block_id: string }[][] = []
    for (const { node, table } of this.edits()) {
      if (!table) continue
      const grid = this.grids.get(node.id)
      if (grid && table.drop.length) {
        const { cols } = node.table!
        const ids = new Set(table.drop.map((i) => node.kids[table.axis === 'row' ? i * cols : i]!.id))
        const at = grid.flatMap((g, i) => (g.id && ids.has(g.id) ? [i] : []))
        while (at.length) {
          const end = at.pop()! + 1
          let start = end - 1
          while (at.at(-1) === start - 1) start = at.pop()!
          const span = table.axis === 'row' ? { delete_table_rows: { row_start_index: start, row_end_index: end } } : { delete_table_columns: { column_start_index: start, column_end_index: end } }
          await this.api.updateBlocks(this.docId, [{ block_id: node.id, ...span } as never])
          grid.splice(start, end - start)
        }
      }
      // 每个请求里同一张表只能出现一次
      table.props.forEach((p, i) => (rounds[i] ??= []).push({ block_id: node.id, update_table_property: p } as never))
    }
    for (const requests of rounds) await this.api.updateBlocks(this.docId, requests)
  }

  // ── 收尾 ──

  /** 撤掉这次新写的内容。撤不掉的记下来，下次先删 */
  private async retreat(done: Edit[]): Promise<Snapshot | undefined> {
    const base = this.work.snapshot
    try {
      const remote = new Remote(await this.api.blocks(this.docId))
      const visit = async (parent: string) => {
        const extra = remote.kids(parent).filter((id) => !this.before.has(id))
        this.live.set(parent, [...remote.kids(parent)])
        await this.drop(parent, extra)
      }
      await visit(this.docId)
      for (const { node, table } of this.edits()) {
        if (!table && node.type !== Type.Grid) await visit(node.id)
        for (const k of node.type === Type.Grid ? node.kids : []) await visit(k.id)
        if (!table) continue
        for (const c of table.cells) await visit(c.node.id)
        await this.dropNewLines(remote, node, table)
      }
      for (const { node, draft } of done) Object.assign(node, { sig: draft.sig, text: draft.text, print: remote.print(node.id), style: draft.block.text?.style, skip: undefined }, linksOf(this.writer, draft))
      return base && { ...base, strays: [] }
    } catch {
      return base && { ...base, strays: [...this.writer.fresh].map((id) => this.writer.ids.get(this.writer.slot(id))!) }
    }
  }

  private async dropNewLines(remote: Remote, node: Node, { axis }: Lines) {
    if (!axis) return
    const { cols, rows } = remote.shape(node.id)
    const cells = chunk(remote.kids(node.id), cols)
    const at = range(0, axis === 'row' ? rows : cols).filter((i) => !this.before.has(axis === 'row' ? cells[i]![0]! : cells[0]![i]!))
    for (const i of at.reverse()) {
      await this.api.updateBlocks(this.docId, [{ block_id: node.id, ...(axis === 'row' ? { delete_table_rows: { row_start_index: i, row_end_index: i + 1 } } : { delete_table_columns: { column_start_index: i, column_end_index: i + 1 } }) } as never])
    }
  }

  private async snapshot(): Promise<Snapshot> {
    const remote = new Remote(await this.api.blocks(this.docId))
    const build = async (list: List): Promise<Node[]> => {
      const out: Node[] = []
      for (const item of list.items) {
        if (item.act === 'put') out.push(await record(this.writer, remote, item.draft))
        else if (item.act === 'stay') out.push(item.skip ? { ...item.node, skip: item.draft.deep } : this.refreshed(item.node, item.draft))
        else out.push(await this.rebuilt(item, remote, build))
      }
      // 没来得及删掉的，下次接着删
      return [...out, ...list.drop.filter((n) => remote.has(n.id))]
    }
    return { title: this.input.doc.title, cover: coverKey(this.input), roots: await build(this.work.list) }
  }

  /** 没改过的内容沿用原来的记录，只更新文内链接指向哪里 */
  private refreshed = (node: Node, draft: Draft): Node => {
    const links = linksOf(this.writer, draft)
    if (!links.links && !node.kids.length) return node
    return { ...node, ...links, kids: node.kids.length === draft.kids.length ? node.kids.map((k, i) => this.refreshed(k, draft.kids[i]!)) : node.kids }
  }

  private async rebuilt(item: Edit, remote: Remote, build: (list: List) => Promise<Node[]>): Promise<Node> {
    const { node, draft, own, settled } = item
    const { text, block_type: type } = draft.block
    const wrote = Boolean(own) || settled === 'same'
    const { skip: _, ...rest } = node
    const next: Node = {
      ...rest, sig: draft.sig, text: draft.text, print: wrote || !node.sig || item.table ? remote.print(node.id) : node.print,
      ...(settled === 'refused' ? {} : { style: text?.style }),
      ...linksOf(this.writer, draft),
    }
    if (item.table) {
      const { cells } = item.table
      next.table = shapeOf(draft.block)
      next.kids = []
      for (const cell of draft.kids) {
        const found = cells.find((c) => c.draft === cell)
        next.kids.push(found ? { ...found.node, sig: cell.sig, print: remote.print(found.node.id), text: cell.text, skip: undefined, kids: await build(found.list) } as Node : await record(this.writer, remote, cell))
      }
    } else if (item.columns) {
      next.kids = []
      for (const c of item.columns) next.kids.push({ ...c.node, sig: c.draft.sig, print: wrote ? remote.print(c.node.id) : c.node.print, text: c.draft.text, skip: undefined, kids: await build(c.list) } as Node)
    } else if (type !== Type.Image) next.kids = item.list ? await build(item.list) : []
    return next
  }
}

const listsOf = (item: Edit): List[] => [...(item.list ? [item.list] : []), ...(item.columns?.map((c) => c.list) ?? []), ...(item.table?.cells.map((c) => c.list) ?? [])]
