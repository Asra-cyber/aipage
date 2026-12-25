import type { Comment, CommentState, Doc, Note, Store } from '../db.ts'
import { ApiError } from '../errors.ts'
import type { RemoteComment } from '../feishu/api.ts'
import { readSource } from '../format/source.ts'
import { align, type Change, changes, common } from '../lib/align.ts'
import { randomCode } from '../lib/crypto.ts'
import { locate, occurrences, type Passages, passagesOf, type Pick, squash, unitsOf } from './passages.ts'

const MAX_TEXT = 5000
/** AI 每隔两秒来问一次，超过这么久没来就当作已经离开 */
const AWAY = 8000
/** 取走意见之后，这么久没有动静就不再显示“正在修改” */
const BUSY = 30 * 60_000

export interface CommentView {
  id: string
  state: CommentState
  kind: Comment['kind']
  quote: string
  label: string
  /** 原文还在、已经改过，或整段删掉了 */
  text: 'kept' | 'changed' | 'gone'
  line: number
  end_line: number
  /** 在网页上找回这一处用 */
  nth: number
  total: number
  notes: SignedNote[]
  /** 交给 AI 之后这一处的变化。parts 太长时没有；只换了图时 media 为 true */
  change?: { parts?: Change[]; media?: boolean }
  /** 正在看的这个人能做什么 */
  can: Rights
  created_at: number
}

/** 给人看的一句话：不带用户 ID，换成姓名。face 是网页上显示的头像 */
export type SignedNote = Omit<Note, 'by'> & { name?: string; face?: string }
type NameOf = (user: string) => string | undefined
type SignOf = (user: string) => { name: string; face?: string } | undefined

/** 作者能处理所有评论，其他人只能处理自己写的 */
export interface Rights {
  /** 修改最后一句 */
  edit: boolean
  reply: boolean
  /** 关闭、重新打开和删除 */
  manage: boolean
}

/** 命令行取到的意见，带上那一段源码 */
export interface Task {
  id: string
  /** 圈中的原文；对全文提的意见为空 */
  quote: string
  where: string
  lines: number[]
  source: string
  /** 同事写的带 name */
  notes: SignedNote[]
}

/**
 * 网页上的评论：用户圈出来，AI 取走去改，改完回复，最后由用户关闭。
 * 分享出去的文档，登录的人都能评论，但只有作者能交给 AI：AI 在作者的电脑上运行，别人的话要作者看过才给它。
 */
export class Review {
  private readonly store: Store
  private readonly parsed = new Map<string, Passages>()
  private readonly agents = new Map<string, { seen: number; taken: number; finished: boolean }>()

  constructor(store: Store) {
    this.store = store
  }

  private passages(doc: Doc): Passages {
    const key = `${doc.id}:${doc.updated_at}`
    let found = this.parsed.get(key)
    if (!found) {
      found = passagesOf(readSource(doc.html))
      if (this.parsed.size > 20) this.parsed.delete(this.parsed.keys().next().value!)
      this.parsed.set(key, found)
    }
    return found
  }

  // ───────────────────────── 权限 ─────────────────────────

  rights(doc: Doc, { notes, state }: Comment, user: string): Rights {
    const owner = user === doc.owner
    const wrote = (n: Note) => n.author === 'user' && (n.by ?? doc.owner) === user
    // 已经交给 AI 的，别人再补充会把它从 AI 那里撤回来
    return { edit: wrote(notes.at(-1)!), reply: owner || state === 'draft' || state === 'done', manage: owner || wrote(notes[0]!) }
  }

  /** 从飞书取回的评论来自作者自己的飞书文档，不给别人看 */
  visible = (doc: Doc, comment: Comment, user: string) => comment.state !== 'ignored' && (user === doc.owner || !comment.origin)

  // ───────────────────────── 用户 ─────────────────────────

  add(doc: Doc, text: unknown, pick: Partial<Pick> | undefined, user: string): Comment {
    const now = Date.now()
    const base = { id: randomCode(8), doc_id: doc.id, state: 'draft' as const, before: null, origin: null, notes: [written(doc, text, user, now)], created_at: now, updated_at: now }
    let comment: Comment = { ...base, kind: 'page', quote: '', label: '全文', first: -1, last: -1 }
    if (pick) {
      const number = (value: unknown) => (Number.isInteger(value) && Number(value) >= 0 ? Number(value) : 0)
      const at: Pick = {
        quote: String(pick.quote ?? '').trim().slice(0, 20_000), line: number(pick.line), endLine: number(pick.endLine), nth: number(pick.nth), total: number(pick.total), block: pick.block === true,
      }
      const passages = this.passages(doc)
      const place = locate(passages, at)
      if (!place) throw new ApiError(400, 'INVALID_ARGUMENT', '没有在源码里找到圈中的内容', '刷新页面后再试，或对全文提意见')
      const [first, last] = place
      const label = at.block ? passages.blocks.find((b) => b.first === first && b.last === last)?.label || '图' : passages.list[first]!.label
      comment = { ...base, kind: at.block ? 'block' : 'text', quote: at.block ? '' : at.quote, label, first, last }
    }
    this.store.saveComment(comment)
    return comment
  }

  /** 修改还没交给 AI 的那句话 */
  edit(doc: Doc, comment: Comment, text: unknown, user: string) {
    if (comment.state !== 'draft') throw new ApiError(409, 'SUBMITTED', '已经交给 AI，不能再修改', '可以补充一条回复')
    this.store.saveComment({ ...comment, notes: [...comment.notes.slice(0, -1), written(doc, text, user)], updated_at: Date.now() })
  }

  /** 用户回复后要再交给 AI；AI 回复后轮到用户确认。user 为空表示是 AI 回复 */
  reply(doc: Doc, comment: Comment, text: unknown, user?: string): Comment {
    if (user === undefined && (comment.state === 'draft' || comment.state === 'closed')) {
      throw new ApiError(409, 'NOT_OPEN', comment.state === 'closed' ? '用户已经关闭了这条评论' : '用户还在写，没有交给 AI', '用 aipage comments 查看待处理的评论')
    }
    const now = Date.now()
    const next: Comment = { ...comment, state: user === undefined ? 'done' : 'draft', notes: [...comment.notes, user === undefined ? { author: 'ai', text: valid(text), at: now } : written(doc, text, user, now)], updated_at: now }
    this.store.saveComment(next)
    return next
  }

  /** 从飞书取回的评论删掉后要记住，下次不再取回 */
  remove(comment: Comment) {
    if (comment.origin) this.store.saveComment({ ...comment, state: 'ignored', updated_at: Date.now() })
    else this.store.deleteComment(comment.id)
  }

  /**
   * 把飞书文档里没解决的评论放进来，先当作草稿，由用户决定要不要交给 AI。
   * spots 是每条评论所在的那一段文字，或第几张图，用来找到源码里的对应位置。返回新取回的条数
   */
  pull(doc: Doc, remote: RemoteComment[], spots: Map<string, Spot>): number {
    const known = new Map(this.store.comments(doc.id).flatMap((c) => (c.origin ? [[c.origin.id, c] as const] : [])))
    const passages = this.passages(doc)
    let count = 0
    for (const r of remote) {
      const replies = (r.reply_list?.replies ?? []).map((x) => ({
        author: 'user' as const, from: 'feishu' as const, at: (x.create_time ?? 0) * 1000,
        text: (x.content?.elements ?? []).map((e) => e.text_run?.text ?? e.docs_link?.url ?? (e.type === 'person' ? '@同事' : '')).join('').trim().slice(0, MAX_TEXT) || '（图片或表情）',
      }))
      if (!replies.length) continue
      const old = known.get(r.comment_id)
      if (old) {
        // 飞书里又有新的回复，重新轮到用户决定
        const more = replies.slice(old.origin!.replies)
        if (!more.length || old.state === 'ignored') continue
        this.store.saveComment({ ...old, state: 'draft', notes: [...old.notes, ...more], origin: { id: r.comment_id, replies: replies.length }, updated_at: Date.now() })
        count++
        continue
      }
      const quote = (r.quote ?? '').trim()
      const spot = r.is_whole ? undefined : spots.get(r.comment_id)
      const drawing = spot?.image === undefined ? undefined : passages.blocks.filter(isImage)[spot.image]
      const [first, last] = r.is_whole ? [-1, -1] : drawing ? [drawing.first, drawing.last] : placeOf(passages, quote, spot?.text)
      const now = Date.now()
      this.store.saveComment({
        id: randomCode(8), doc_id: doc.id, kind: r.is_whole ? 'page' : drawing ? 'block' : 'text', quote: r.is_whole || drawing ? '' : quote.slice(0, 20_000), label: r.is_whole ? '全文' : (drawing?.label ?? ''), first, last,
        state: 'draft', before: null, notes: replies, origin: { id: r.comment_id, replies: replies.length }, created_at: now, updated_at: now,
      })
      count++
    }
    return count
  }

  close(comment: Comment) {
    this.store.saveComment({ ...comment, state: 'closed', updated_at: Date.now() })
  }

  reopen(comment: Comment) {
    if (comment.state === 'closed') this.store.saveComment({ ...comment, state: comment.notes.at(-1)!.author === 'ai' ? 'done' : 'draft', updated_at: Date.now() })
  }

  /** 把攒下的意见一起交给 AI，并记下现在的内容。seen 是作者看到的最后一句话的时间，同事在这之后写的先不交 */
  submit(doc: Doc, seen = 0): number {
    const drafts = this.store.comments(doc.id).filter((c) => c.state === 'draft' && c.notes.every((n) => !n.by || n.at <= seen))
    const passages = drafts.length ? this.passages(doc) : undefined
    for (const c of drafts) this.store.saveComment({ ...c, state: 'open', before: c.first < 0 ? null : snapshot(passages!, c), updated_at: Date.now() })
    return drafts.length
  }

  /** 全部满意：关闭 AI 回复过的，并让等着的 AI 知道可以结束了 */
  finish(doc: Doc) {
    for (const c of this.store.comments(doc.id)) if (c.state === 'done') this.close(c)
    const agent = this.agents.get(doc.id)
    if (agent) agent.finished = true
  }

  // ───────────────────────── 显示 ─────────────────────────

  counts(docId: string): Partial<Record<'draft' | 'open' | 'done', number>> | undefined {
    const states = this.store.comments(docId).map((c) => c.state).filter((s) => s !== 'closed' && s !== 'ignored')
    return states.length ? Object.fromEntries([...new Set(states)].map((s) => [s, states.filter((x) => x === s).length])) : undefined
  }

  /** 还没关闭、这个人看得到的评论有几条 */
  live = (doc: Doc, user: string): number => this.store.comments(doc.id).filter((c) => c.state !== 'closed' && this.visible(doc, c, user)).length

  private signed = (doc: Doc, notes: Note[], signOf: SignOf): SignedNote[] =>
    notes.map(({ by, ...n }) => ({ ...n, ...(n.author === 'user' && !n.from ? signOf(by ?? doc.owner) : undefined) }))

  /** 按在文中的先后排列，对全文提的放在最前。user 是正在看的人 */
  view(doc: Doc, user: string, signOf: SignOf): CommentView[] {
    const comments = this.store.comments(doc.id).filter((c) => this.visible(doc, c, user))
    if (!comments.length) return []
    const passages = this.passages(doc)
    const order = (c: Comment) => (c.kind === 'page' ? -1 : c.first < 0 ? Number.POSITIVE_INFINITY : c.first)
    return comments.sort((a, b) => order(a) - order(b) || a.created_at - b.created_at).map((c) => {
      const { id, state, kind, quote, label, created_at } = c
      const base = { id, state, kind, quote, label, notes: this.signed(doc, c.notes, signOf), can: this.rights(doc, c, user), created_at, line: 0, end_line: 0, nth: 0, total: 0 }
      if (kind === 'page') return { ...base, text: 'kept' as const }
      if (c.first < 0) return { ...base, text: 'gone' as const }
      const [from, to] = [passages.list[c.first]!, passages.list[c.last]!]
      const now = snapshot(passages, c)
      // 改动里有以前的内容，和修改历史一样只给作者看
      const change = user === doc.owner && state !== 'draft' && c.before && c.before.source !== now.source
        // 图的文字是画图用的源码，显示出来没有意义
        ? c.before.text === now.text || passages.list.slice(c.first, c.last + 1).every((p) => p.kind === 'media') ? { media: true } : { parts: changes(c.before.text, now.text) }
        : undefined
      let [nth, total, kept] = [0, 0, kind === 'block']
      if (kind === 'block') nth = Math.max(0, passages.blocks.filter((b) => b.line === from.line).findIndex((b) => b.first === c.first && b.last === c.last))
      else {
        const found = occurrences(passages, quote)
        const at = found.findIndex(([first, last]) => first >= c.first && last <= c.last)
        ;[nth, total, kept] = [Math.max(0, at), found.length, at >= 0]
      }
      return { ...base, text: kept ? 'kept' as const : 'changed' as const, line: from.line, end_line: to.endLine, nth, total, ...(change ? { change } : {}) }
    })
  }

  /** waiting：AI 正等着用户提意见；working：AI 已经取走意见 */
  agent(doc: Doc): 'waiting' | 'working' | '' {
    const agent = this.agents.get(doc.id)
    if (!agent) return ''
    if (Date.now() - agent.seen < AWAY && !agent.finished) return 'waiting'
    return Date.now() - agent.taken < BUSY && this.store.comments(doc.id).some((c) => c.state === 'open') ? 'working' : ''
  }

  // ───────────────────────── AI ─────────────────────────

  /** 交给 AI 的意见。wait 表示 AI 会一直等到用户点“交给 AI” */
  tasks(doc: Doc, wait: boolean, nameOf: NameOf): { finished: boolean; tasks: Task[] } {
    const agent = this.agents.get(doc.id) ?? { seen: 0, taken: 0, finished: false }
    this.agents.set(doc.id, agent)
    // 上一次等待留下的结束标记，不影响新的一次
    if (!wait || Date.now() - agent.seen > AWAY) agent.finished = false
    const open = this.store.comments(doc.id).filter((c) => c.state === 'open')
    if (open.length) Object.assign(agent, { seen: 0, taken: Date.now(), finished: false })
    else if (wait) agent.seen = Date.now()
    const passages = open.length ? this.passages(doc) : undefined
    const finished = agent.finished
    if (finished) Object.assign(agent, { seen: 0, finished: false })
    return {
      finished,
      tasks: open.sort((a, b) => a.first - b.first).map((c) => {
        const [from, to] = [passages!.list[c.first], passages!.list[c.last]]
        const where = c.kind === 'page' ? '全文' : !from ? '原文已经删掉' : c.kind === 'block' ? c.label : c.label || '正文'
        return { id: c.id, quote: c.quote, where, lines: from ? [...new Set([from.line, to!.endLine])] : [], source: from ? snapshot(passages!, c).source.slice(0, 4000) : (c.before?.source ?? '').slice(0, 4000), notes: this.signed(doc, c.notes, (user) => {
          const name = user === doc.owner ? undefined : nameOf(user)
          return name ? { name } : undefined
        }) }
      }),
    }
  }

  // ───────────────────────── 跟随修改 ─────────────────────────

  /** 内容要换成 html 时，让每条评论跟到对应的段落 */
  follow(doc: Doc, html: string) {
    const comments = this.store.comments(doc.id).filter((c) => c.kind !== 'page')
    if (!comments.length || doc.html === html) return
    const [before, after] = [this.passages(doc), passagesOf(readSource(html))]
    const map = align(unitsOf(before), unitsOf(after))
    for (const c of comments) {
      const place = move(c, map, after)
      if (place[0] !== c.first || place[1] !== c.last) this.store.saveComment({ ...c, first: place[0], last: place[1] })
    }
  }
}

/** 飞书评论所在的位置 */
export interface Spot {
  text?: string
  /** 全文第几张图，从 0 开始 */
  image?: number
}

const isImage = (b: { label: string }) => b.label.startsWith('图')

/** 飞书评论对应源码的哪一段：先按整段文字找，再按圈中的原文找 */
function placeOf(passages: Passages, quote: string, text: string | undefined): [number, number] {
  const whole = text ? squash(text) : ''
  const at = whole ? passages.list.findIndex((p) => p.text === whole) : -1
  if (at >= 0) return [at, at]
  const found = occurrences(passages, quote)
  if (!found.length || !whole) return found[0] ?? [-1, -1]
  // 这一段后来改过：取原文相同、整段又最像的一处
  return found.reduce((best, f) => (closeness(passages.list[f[0]]!.text, whole) > closeness(passages.list[best[0]]!.text, whole) ? f : best))
}

const closeness = (a: string, b: string) => common([...a], [...b]).length / Math.max(a.length, b.length, 1)

function move(c: Comment, map: ([number, number] | null)[], after: Passages): [number, number] {
  const spots = c.first < 0 ? [] : map.slice(c.first, c.last + 1).filter((r) => r !== null)
  let place: [number, number] | undefined
  if (spots.length) {
    place = [Math.min(...spots.map((s) => s[0])), Math.max(...spots.map((s) => s[1]))]
    // 圈中的几段被挪到了相距很远的地方，只跟第一段
    if (place[1] - place[0] > (c.last - c.first + 1) * 3 + 6) place = spots[0]!
  }
  if (c.kind === 'text' && !(place && squash(textOf(after, place, 'text')).includes(squash(c.quote)))) {
    // 这句话搬进了别的段落，例如两段合成一段
    const found = occurrences(after, c.quote)
    if (found.length === 1 && squash(c.quote).length >= 4) place = found[0]!
  }
  return place ?? [-1, -1]
}

const textOf = ({ list }: Passages, [first, last]: [number, number], field: 'text' | 'plain') => list.slice(first, last + 1).map((p) => p[field]).filter(Boolean).join('\n')

const snapshot = (passages: Passages, { first, last }: Comment) => ({
  text: textOf(passages, [first, last], 'plain'),
  source: passages.source.slice(passages.list[first]!.start, passages.list[last]!.end),
})

const written = (doc: Doc, text: unknown, user: string, at = Date.now()): Note => ({ author: 'user', text: valid(text), at, ...(user === doc.owner ? {} : { by: user }) })

function valid(text: unknown): string {
  const value = typeof text === 'string' ? text.trim() : ''
  if (!value) throw new ApiError(400, 'INVALID_ARGUMENT', '内容不能为空')
  if (value.length > MAX_TEXT) throw new ApiError(400, 'INVALID_ARGUMENT', `内容超过 ${MAX_TEXT} 字`)
  return value
}
