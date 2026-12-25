/** 比对两段内容，全程只看文字，不涉及模型。评论找回位置、显示改前改后都用它 */

/** 超过这个规模时不再逐格计算，改为先找两边都只出现一次的内容作为分界 */
const MAX_CELLS = 4_000_000

/** 最长公共子序列：两边相同的内容一一对应，返回下标 */
export function common(a: string[], b: string[]): [number, number][] {
  const out: [number, number][] = []
  const solve = (a0: number, a1: number, b0: number, b1: number) => {
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) out.push([a0++, b0++])
    const tail: [number, number][] = []
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) tail.push([--a1, --b1])
    const [n, m] = [a1 - a0, b1 - b0]
    if (n && m) {
      if (n * m <= MAX_CELLS) table(a0, a1, b0, b1)
      else {
        let [x, y] = [a0, b0]
        for (const [i, j] of anchors(a0, a1, b0, b1)) {
          solve(x, i, y, j)
          out.push([i, j])
          ;[x, y] = [i + 1, j + 1]
        }
        // 没有任何分界时到此为止，当作全部重写
        if (x > a0 || y > b0) solve(x, a1, y, b1)
      }
    }
    out.push(...tail.reverse())
  }
  const table = (a0: number, a1: number, b0: number, b1: number) => {
    const [n, m] = [a1 - a0, b1 - b0]
    const size = new Uint16Array((n + 1) * (m + 1))
    const at = (i: number, j: number) => i * (m + 1) + j
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        size[at(i, j)] = a[a0 + i] === b[b0 + j] ? size[at(i + 1, j + 1)]! + 1 : Math.max(size[at(i + 1, j)]!, size[at(i, j + 1)]!)
      }
    }
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (a[a0 + i] === b[b0 + j]) out.push([a0 + i++, b0 + j++])
      else if (size[at(i + 1, j)]! >= size[at(i, j + 1)]!) i++
      else j++
    }
  }
  /** 两边都只出现一次、并且先后顺序一致的内容 */
  const anchors = (a0: number, a1: number, b0: number, b1: number) => {
    const left = once(a, a0, a1)
    const right = once(b, b0, b1)
    const pairs = [...left].filter(([text]) => right.has(text)).map(([text, i]) => [i, right.get(text)!] as [number, number]).sort((x, y) => x[0] - y[0])
    // 最长递增子序列
    const ends: number[] = []
    const prev = new Array<number>(pairs.length)
    pairs.forEach(([, j], k) => {
      let [lo, hi] = [0, ends.length]
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (pairs[ends[mid]!]![1] < j) lo = mid + 1
        else hi = mid
      }
      prev[k] = lo ? ends[lo - 1]! : -1
      ends[lo] = k
    })
    const chain: [number, number][] = []
    for (let k = ends.at(-1) ?? -1; k >= 0; k = prev[k]!) chain.push(pairs[k]!)
    return chain.reverse()
  }
  solve(0, a.length, 0, b.length)
  return out
}

function once(list: string[], from: number, to: number): Map<string, number> {
  const seen = new Map<string, number>()
  for (let i = from; i < to; i++) seen.set(list[i]!, seen.has(list[i]!) ? -1 : i)
  for (const [text, i] of seen) if (i < 0) seen.delete(text)
  return seen
}

/** 相邻两个字的组合，用来衡量两段文字有多像 */
function pairsOf(text: string): Map<string, number> {
  const out = new Map<string, number>()
  if (text.length < 2) return out.set(text, 1)
  for (let i = 0; i < text.length - 1; i++) {
    const pair = text.slice(i, i + 2)
    out.set(pair, (out.get(pair) ?? 0) + 1)
  }
  return out
}

function likeness(a: Map<string, number>, b: Map<string, number>): number {
  let [same, total] = [0, 0]
  for (const [pair, n] of a) {
    same += Math.min(n, b.get(pair) ?? 0)
    total += n
  }
  for (const n of b.values()) total += n
  return total ? (2 * same) / total : 0
}

/** a 里有多少是从 b 来的 */
function share(a: Map<string, number>, b: Map<string, number>): number {
  let [same, total] = [0, 0]
  for (const [pair, n] of a) {
    same += Math.min(n, b.get(pair) ?? 0)
    total += n
  }
  return total ? same / total : 0
}

export interface Unit {
  /** 种类不同的内容不会互相对应，例如图片和文字 */
  kind: string
  text: string
}

/** 改写后仍然认为是同一段的最低相似度 */
const LIKE = 0.3
const MAX_PAIRS = 250_000

/** 从两边各取几段，配出最可能对应的：先后顺序不变，总的相似度最高 */
function alike(before: Unit[], after: Unit[], old: number[], now: number[]): [number, number][] {
  const [p, q] = [old.map((i) => pairsOf(before[i]!.text)), now.map((j) => pairsOf(after[j]!.text))]
  const [n, m] = [old.length, now.length]
  const scores = Array.from({ length: n }, (_, i) => Float64Array.from({ length: m }, (_, j) => {
    if (before[old[i]!]!.kind !== after[now[j]!]!.kind) return 0
    const s = likeness(p[i]!, q[j]!)
    return s >= LIKE ? s : 0
  }))
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const s = scores[i]![j]!
      best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, s ? s + best[i + 1]![j + 1]! : 0)
    }
  }
  const found: [number, number][] = []
  for (let i = 0, j = 0; i < n && j < m; ) {
    const s = scores[i]![j]!
    if (s && best[i]![j] === s + best[i + 1]![j + 1]!) found.push([old[i++]!, now[j++]!])
    else if (best[i]![j] === best[i + 1]![j]) i++
    else j++
  }
  return found
}

/** 一一对应，先后顺序不变：先配 key 相同的，再配相似的，最后，同一种类两边各剩一个的也配成一对。种类不同的不配 */
export function pairUp(before: (Unit & { key: string })[], after: (Unit & { key: string })[]): [number, number][] {
  const out = common(before.map((u) => u.key), after.map((u) => u.key))
  const between = (pairs: [number, number][], fill: (old: number[], now: number[]) => [number, number][]) => {
    const all: [number, number][] = []
    let [x, y] = [0, 0]
    for (const [i, j] of [...pairs, [before.length, after.length] as [number, number]]) {
      if (i > x && j > y) all.push(...fill(range(x, i), range(y, j)))
      if (i < before.length) all.push([i, j])
      ;[x, y] = [i + 1, j + 1]
    }
    return all
  }
  const similar = between(out, (old, now) => (old.length * now.length <= MAX_PAIRS ? alike(before, after, old, now) : []))
  return between(similar, (old, now) => {
    const only = (list: number[], units: Unit[], kind: string) => list.filter((i) => units[i]!.kind === kind)
    const found = old.flatMap((i): [number, number][] => {
      const { kind } = before[i]!
      const match = only(now, after, kind)
      return match.length === 1 && only(old, before, kind).length === 1 ? [[i, match[0]!]] : []
    })
    let floor = -1
    return found.filter(([, j]) => j > floor && ((floor = j), true))
  })
}

/**
 * 旧内容的每一段，现在是新内容的哪几段 [起, 止]；已经删掉的是 null。
 * 一段拆成几段时对应全部几段；换了位置但文字没变的，跟到新位置
 */
export function align(before: Unit[], after: Unit[]): ([number, number] | null)[] {
  const key = (u: Unit) => `${u.kind}\0${u.text}`
  const [a, b] = [before.map(key), after.map(key)]
  const out: ([number, number] | null)[] = before.map(() => null)
  const taken = new Set<number>()
  const link = (i: number, from: number, to = from) => {
    out[i] = [from, to]
    for (let j = from; j <= to; j++) taken.add(j)
  }
  const same = common(a, b)
  for (const [i, j] of same) link(i, j)

  // 只是换了位置
  const free = after.map((_, j) => j).filter((j) => !taken.has(j))
  const moved = once(free.map((j) => b[j]!), 0, free.length)
  const lost = before.map((_, i) => i).filter((i) => !out[i])
  for (const [text, k] of once(lost.map((i) => a[i]!), 0, lost.length)) {
    const j = moved.get(text)
    if (j !== undefined && before[lost[k]!]!.text.length >= 6) link(lost[k]!, free[j]!)
  }

  let [x, y] = [0, 0]
  for (const [i, j] of [...same, [before.length, after.length] as const]) {
    gap(range(x, i).filter((k) => !out[k]), range(y, j).filter((k) => !taken.has(k)))
    ;[x, y] = [i + 1, j + 1]
  }
  return out

  /** 两处相同内容之间的部分：找出改写前后最可能对应的段落 */
  function gap(old: number[], now: number[]) {
    if (!old.length || !now.length) return
    if (old.length === 1) {
      // 一段拆成了几段：取沿用了原来文字的那些，旁边新写的不算。完全重写时，这一处的新内容都算
      const from = pairsOf(before[old[0]!]!.text)
      const parts = now.filter((j) => before[old[0]!]!.kind === after[j]!.kind && share(pairsOf(after[j]!.text), from) >= LIKE)
      return link(old[0]!, (parts.length ? parts : now)[0]!, (parts.length ? parts : now).at(-1)!)
    }
    if (old.length * now.length <= MAX_PAIRS) for (const [i, j] of alike(before, after, old, now)) link(i, j)
    // 找不到相似的，对应到前后两段之间剩下的新内容
    let floor = now[0]! - 1
    for (const [k, i] of old.entries()) {
      if (out[i]) {
        floor = Math.max(floor, out[i][1])
        continue
      }
      const next = old.slice(k + 1).find((n) => out[n])
      const rest = now.filter((j) => j > floor && j < (next === undefined ? Number.POSITIVE_INFINITY : out[next]![0]) && !taken.has(j))
      if (rest.length) {
        // 剩下的几段都没有对应时，平均分给它们
        const waiting = old.slice(k).filter((n) => !out[n] && (next === undefined || n < next)).length
        const mine = rest.slice(0, Math.max(1, Math.ceil(rest.length / waiting)))
        link(i, mine[0]!, mine.at(-1)!)
        floor = mine.at(-1)!
      }
    }
  }
}

const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i)

export type Change = [kind: 'same' | 'cut' | 'add', text: string]

/** 逐字比对：中文按字，其他按词。太长时返回 undefined */
export function changes(before: string, after: string): Change[] | undefined {
  const words = (text: string) => text.match(/(?:(?!\p{Script=Han})[\p{L}\p{N}_])+|[^]/gu) ?? []
  const [a, b] = [words(before), words(after)]
  if (a.length * b.length > MAX_CELLS) return undefined
  const out: Change[] = []
  const add = (kind: Change[0], text: string) => {
    if (!text) return
    const last = out.at(-1)
    if (last?.[0] === kind) last[1] += text
    else out.push([kind, text])
  }
  let [x, y] = [0, 0]
  for (const [i, j] of [...tidy(common(a, b), a), [a.length, b.length] as const]) {
    add('cut', a.slice(x, i).join(''))
    add('add', b.slice(y, j).join(''))
    if (i < a.length) add('same', a[i]!)
    ;[x, y] = [i + 1, j + 1]
  }
  return out
}

/** 去掉零星碰巧相同的字，否则改动会碎得看不清 */
function tidy(pairs: [number, number][], a: string[]): [number, number][] {
  const runs: [number, number][][] = []
  for (const p of pairs) {
    const last = runs.at(-1)?.at(-1)
    if (last && p[0] === last[0] + 1 && p[1] === last[1] + 1) runs.at(-1)!.push(p)
    else runs.push([p])
  }
  return runs.filter((run, k) => k === 0 || k === runs.length - 1 || run.map(([i]) => a[i]).join('').trim().length >= 2).flat()
}
