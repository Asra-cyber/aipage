import { type Change, changes, pairUp } from '../lib/align.ts'
import { readSource } from '../format/source.ts'
import { type Passage, type Passages, passagesOf } from './passages.ts'

/** 一处改动。cut、add 是整段删掉或新写的，edit 是一段里改了几个字 */
export interface Edit {
  kind: 'edit' | 'add' | 'cut'
  /** 所在的小节，取前面最近的标题 */
  place: string
  parts: Change[]
}

export interface Comparison {
  edits: Edit[]
  /** 只换了位置的段落数 */
  moved: number
  /** 文字没变，只改了格式的段落数 */
  restyled: number
}

/** 没变的部分只留改动前后这么多字，看得出上下文就行 */
const NEAR = 24
/** 整段新增或删掉的，最多显示这么多字 */
const LONGEST = 400
/** 相同的字少于这个比例，当作删掉旧的、写了新的，分两行列出。很短的（例如表格里的数字）仍然放在一行 */
const SAME = 0.25
const SHORT = 40

/** 两版之间改了哪些地方，按在文中的先后排列 */
export function compare(before: string, after: string): Comparison {
  const [old, now] = [passagesOf(readSource(before)), passagesOf(readSource(after))]
  const units = (p: Passages) => p.list.map((x) => {
    const text = x.kind === 'media' ? sourceOf(p, x) : x.text
    return { kind: x.kind, text, key: `${x.kind}\0${text}` }
  })
  const [places, nowPlaces] = [placesOf(old), placesOf(now)]
  const edits: (Edit & { key: string })[] = []
  let restyled = 0
  const whole = (kind: 'cut' | 'add', p: Passages, i: number, place: string) => {
    const x = p.list[i]!
    edits.push({ kind, place, parts: [[kind, clip(wordsOf(x))]], key: `${x.kind}\0${x.kind === 'media' ? sourceOf(p, x) : x.text}` })
  }
  let [i, j] = [0, 0]
  for (const [a, b] of [...pairUp(units(old), units(now)), [old.list.length, now.list.length] as const]) {
    for (; i < a; i++) whole('cut', old, i, places[i]!)
    for (; j < b; j++) whole('add', now, j, nowPlaces[j]!)
    const [x, y] = [old.list[a], now.list[b]]
    if (!x || !y) break
    if (x.kind === 'media' ? sourceOf(old, x) !== sourceOf(now, y) : x.text !== y.text) {
      const parts = x.kind === 'text' ? changes(x.plain, y.plain) : undefined
      if (parts && (kept(parts) >= SAME || x.plain.length + y.plain.length <= SHORT)) edits.push({ kind: 'edit', place: nowPlaces[b]!, parts: trim(parts), key: '' })
      else {
        whole('cut', old, a, nowPlaces[b]!)
        whole('add', now, b, nowPlaces[b]!)
      }
    } else if (flat(sourceOf(old, x)) !== flat(sourceOf(now, y))) restyled++
    ;[i, j] = [a + 1, b + 1]
  }

  // 在一处删掉、又原样出现在另一处的，只是换了位置
  let moved = 0
  for (const cut of edits.filter((e) => e.kind === 'cut' && e.key.length > 10)) {
    const add = edits.findIndex((e) => e.kind === 'add' && e.key === cut.key)
    if (add < 0) continue
    edits.splice(add, 1)
    edits.splice(edits.indexOf(cut), 1)
    moved++
  }
  return { edits: edits.map(({ key: _, ...e }) => e), moved, restyled }
}

const sourceOf = ({ source }: Passages, p: Passage) => source.slice(p.start, p.end)
const flat = (html: string) => html.replace(/\s+/g, ' ')
const wordsOf = (p: Passage) => (p.kind === 'media' ? `（${p.label}）` : p.plain)
const clip = (text: string) => (text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text)

/** 每一段前面最近的标题。标题自己不用再写一遍 */
function placesOf(p: Passages): string[] {
  let heading = ''
  return p.list.map((x) => {
    if (!/^<(?:h[1-9]|title)\b/i.test(sourceOf(p, x))) return heading
    heading = p.source.startsWith('<title', x.start) ? '' : x.plain.slice(0, 60)
    return ''
  })
}

function kept(parts: Change[]): number {
  const size = (kind?: Change[0]) => parts.reduce((sum, [k, text]) => sum + (!kind || k === kind ? text.length : 0), 0)
  return (2 * size('same')) / (size() + size('same') || 1)
}

const trim = (parts: Change[]): Change[] =>
  parts.map(([kind, text], i) => {
    const [first, last] = [i === 0, i === parts.length - 1]
    if (kind !== 'same') return [kind, clip(text)]
    if (text.length <= NEAR * 2) return [kind, text]
    return [kind, `${first ? '' : text.slice(0, NEAR)}…${last ? '' : text.slice(-NEAR)}`]
  })
