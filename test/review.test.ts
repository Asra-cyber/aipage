import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { readSource } from '../src/format/source.ts'
import { align, changes, common } from '../src/lib/align.ts'
import { locate, occurrences, passagesOf, squash, unitsOf } from '../src/review/passages.ts'
import { HOSTED, page, setup } from './helpers.ts'
import { USERS } from './mock-feishu.ts'

/** 结果可重复的随机数 */
export function random(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
}

const units = (...texts: string[]) => texts.map((text) => ({ kind: 'text', text }))
const at = (passages: ReturnType<typeof passagesOf>, quote: string, line = 0) =>
  locate(passages, { quote, line, endLine: line, nth: 0, total: occurrences(passages, quote).length, block: false })

describe('比对', () => {
  it('相同的内容一一对应，顺序不乱', () => {
    assert.deepEqual(common([...'abcdef'], [...'axcdyf']), [[0, 0], [2, 2], [3, 3], [5, 5]])
    assert.deepEqual(common([], ['a']), [])
  })

  it('内容很多时结果仍然正确', () => {
    const a = Array.from({ length: 6000 }, (_, i) => `段落 ${i}`)
    const b = a.flatMap((x, i) => (i % 97 === 0 ? [] : i % 101 === 0 ? [x, `新增 ${i}`] : [x]))
    const started = performance.now()
    const pairs = common(a, b)
    assert.equal(pairs.length, a.filter((_, i) => i % 97 !== 0).length)
    assert.ok(pairs.every(([i, j]) => a[i] === b[j]))
    assert.ok(performance.now() - started < 2000)
  })

  it('改写、拆分、删除、移动后都能对应上', () => {
    const before = units('今年收入增长了四成主要来自华东', '第二段讲成本', '第三段讲人员安排和招聘', '最后一段是总结')
    assert.deepEqual(align(before, units('新的开头', '今年收入增长四成，来自华东', '第二段讲成本', '第三段讲人员安排和招聘', '最后一段是总结')), [[1, 1], [2, 2], [3, 3], [4, 4]])
    assert.deepEqual(align(before, units('收入增长四成', '主要来自华东', '第二段讲成本', '第三段讲人员安排和招聘', '最后一段是总结'))[0], [0, 1])
    assert.deepEqual(align(before, units('今年收入增长了四成主要来自华东', '第三段讲人员安排和招聘', '最后一段是总结')), [[0, 0], null, [1, 1], [2, 2]])
    assert.deepEqual(align(before, units('第三段讲人员安排和招聘', '今年收入增长了四成主要来自华东', '第二段讲成本', '最后一段是总结')), [[1, 1], [2, 2], [0, 0], [3, 3]])
    // 完全重写也算同一段
    assert.deepEqual(align(units('甲甲甲', '开头写得太长了', '乙乙乙'), units('甲甲甲', '一句话', '乙乙乙'))[1], [1, 1])
  })

  it('随机增删改后，没动过的段落都能找到，对应关系不越界', () => {
    const rand = random(7)
    const words = '收入成本利润用户增长下降华东华南产品研发市场季度计划风险'
    const line = () => Array.from({ length: 6 + Math.floor(rand() * 20) }, () => words[Math.floor(rand() * words.length)]).join('')
    for (let round = 0; round < 300; round++) {
      const before = Array.from({ length: 1 + Math.floor(rand() * 14) }, line)
      const kept: [number, number][] = []
      const after: string[] = []
      before.forEach((text, i) => {
        const dice = rand()
        if (dice < 0.12) return
        if (dice < 0.24) after.push(line())
        if (dice > 0.8) after.push(`${text.slice(0, -2)}改`)
        else {
          kept.push([i, after.length])
          after.push(text)
        }
      })
      const result = align(units(...before), units(...after))
      assert.equal(result.length, before.length)
      for (const [i, j] of kept) assert.equal(after[result[i]![0]], after[j], `第 ${round} 轮`)
      for (const r of result) if (r) assert.ok(r[0] >= 0 && r[0] <= r[1] && r[1] < after.length)
    }
  })

  it('改前改后逐字显示，拼起来就是原文', () => {
    assert.deepEqual(changes('收入增长 40%，主要来自华东', '收入增长 42%，主要来自华南'), [['same', '收入增长 '], ['cut', '40'], ['add', '42'], ['same', '%，主要来自华'], ['cut', '东'], ['add', '南']])
    const rand = random(3)
    for (let i = 0; i < 200; i++) {
      const text = () => Array.from({ length: Math.floor(rand() * 40) }, () => '甲乙丙 ab1，\n'[Math.floor(rand() * 9)]).join('')
      const [a, b] = [text(), text()]
      const parts = changes(a, b)!
      assert.equal(parts.filter(([k]) => k !== 'add').map(([, t]) => t).join(''), a)
      assert.equal(parts.filter(([k]) => k !== 'cut').map(([, t]) => t).join(''), b)
    }
  })
})

describe('评论的位置', () => {
  it('飞书文档按段落、列表项和单元格划分，表格和图可以整块选中', () => {
    const passages = passagesOf(readSource(page(`<h1>第一章</h1>
<p>开头<strong>加粗</strong>结尾</p>
<ul>
  <li>外层
    <ul><li>里层</li></ul>
  </li>
</ul>
<table><tr><th>名称</th><td><p>甲</p><p>乙</p></td></tr></table>
<whiteboard type="mermaid">graph LR
A --> B</whiteboard>
<img src="./images/架构.png" alt="架构图">
<callout><p>提醒</p></callout>`)))
    assert.deepEqual(passages.list.map((p) => [p.text, p.line]), [
      ['测试', 1], ['第一章', 1], ['开头加粗结尾', 2], ['外层', 4], ['里层', 5], ['名称', 8], ['甲', 8], ['乙', 8], ['graphLRA-->B', 9], ['', 11], ['提醒', 12],
    ])
    assert.deepEqual(passages.blocks.map((b) => [b.label, b.line, b.first, b.last]), [['表格', 8, 5, 7], ['图', 9, 8, 8], ['图片：架构图', 11, 9, 9]])
    assert.equal(passages.source.slice(passages.list[2]!.start, passages.list[2]!.end), '<p>开头<strong>加粗</strong>结尾</p>')
  })

  it('自由排版的任意结构都能划分，脚本和样式不算', () => {
    const passages = passagesOf(readSource(page(`<style>.a{color:red}</style><div class="hero"><div><b>42%</b> <span>同比增长</span></div>直接写的字<a class="card"><h3>卡片</h3><p>说明</p></a></div><script>var x = '不算'</script><svg><text>图里的字</text></svg>`, '<title>页</title><meta name="mode" content="free">')))
    assert.deepEqual(passages.list.map((p) => p.text), ['42%同比增长', '直接写的字', '卡片', '说明', '图里的字'])
  })

  it('重复出现的文字按第几次区分，跨段的选择对应多段', () => {
    const passages = passagesOf(readSource(page('<p>成本下降</p>\n<p>收入上升</p>\n<p>成本下降</p>')))
    const pick = { quote: '成本下降', line: 3, endLine: 3, block: false }
    assert.deepEqual(locate(passages, { ...pick, nth: 1, total: 2 }), [3, 3])
    // 网页上的次数对不上时，用最近的一处
    assert.deepEqual(locate(passages, { ...pick, nth: 0, total: 5 }), [3, 3])
    assert.deepEqual(at(passages, '下降\n收入上升\n\n成本'), [1, 3])
    // 文字对不上时用行号
    assert.deepEqual(locate(passages, { ...pick, quote: '算出来的 128', line: 2, endLine: 2, nth: 0, total: 1 }), [2, 2])
    assert.equal(locate(passages, { ...pick, quote: '没有', line: 0, endLine: 0, nth: 0, total: 1 }), null)
  })

  it('同一篇内容换了写作方式，段落仍然对得上', () => {
    const one = passagesOf(readSource(page('<h1>结论</h1><p>今年增长四成。</p><ul><li>华东</li><li>华南</li></ul>')))
    const two = passagesOf(readSource(page('<main><section><h2>结论</h2><p>今年增长四成。</p><div class="items"><span>华东</span></div><div>华南</div></section></main>', '<title>测试</title><meta name="mode" content="free">')))
    const map = align(unitsOf(one), unitsOf(two))
    assert.deepEqual(map.slice(1).map((r) => r && two.list[r[0]]!.text), ['结论', '今年增长四成。', '华东', '华南'])
  })

  it('空白不影响比较', () => assert.equal(squash(' 甲\u00a0乙\n\u200b丙 '), '甲乙丙'))
})

describe('圈着改', () => {
  let t: Awaited<ReturnType<typeof setup>>
  before(async () => void (t = await setup()))
  after(() => t.close())

  const save = async (html: string, id?: string): Promise<string> => (await (id ? t.api('PUT', `/documents/${id}`, { html }) : t.api('POST', '/documents', { html }))).json.id
  const pick = (quote: string, line: number, extra: object = {}) => ({ quote, line, endLine: line, nth: 0, total: 1, block: false, ...extra })
  const add = async (id: string, text: string, on?: object): Promise<string> => {
    const r = await t.api('POST', `/documents/${id}/comments`, { text, pick: on })
    assert.equal(r.status, 200, r.text)
    return r.json.id
  }
  const list = async (id: string) => (await t.api('GET', `/documents/${id}/comments`)).json

  it('提意见、交给 AI、改完回复、用户关闭，全程走通', async () => {
    const file = join(t.home, 'plan.html')
    writeFileSync(file, page('\n<p>背景说了很多很多废话，其实只想说明收入增长。</p>\n<p>第二段不变。</p>\n<table><tr><td>甲</td></tr></table>'))
    assert.deepEqual([(await t.cli(['comments', 'plan.html'])).code, (await t.cli(['comments', 'plan.html'])).error.code], [5, 'NOT_FOUND'])
    const { id } = (await t.cli(['push', 'plan.html'])).json
    const one = await add(id, '太啰嗦，压成一句', pick('背景说了很多很多废话', 2))
    const two = await add(id, '加一列数量', { ...pick('', 4), block: true })
    const all = await add(id, '整体语气正式一些')
    assert.deepEqual((await list(id)).comments.map((c: any) => [c.id, c.state, c.label, c.line]), [[all, 'draft', '全文', 0], [one, 'draft', '', 2], [two, 'draft', '表格', 4]])

    // 还没交给 AI 时取不到，并说明原因
    const early = await t.cli(['comments', 'plan.html'])
    assert.deepEqual([early.json.comments, early.json.drafts], [[], 3])
    assert.match(early.json.next, /交给 AI/)

    assert.equal((await t.api('POST', `/documents/${id}/comments/submit`)).json.submitted, 3)
    const tasks = (await t.cli(['comments', 'plan.html'])).json
    assert.equal(tasks.stale, undefined)
    assert.deepEqual(tasks.comments.map((c: any) => [c.id, c.where, c.lines, c.source.slice(0, 7), c.notes[0].text]), [
      [all, '全文', [], '', '整体语气正式一些'], [one, '正文', [2], '<p>背景说了', '太啰嗦，压成一句'], [two, '表格', [4], '<td>甲</', '加一列数量'],
    ])
    assert.equal((await list(id)).agent, 'working')

    writeFileSync(file, page('\n<p>新加的开头。</p>\n<p>收入增长。</p>\n<p>第二段不变。</p>\n<table><tr><td>甲</td><td>1</td></tr></table>'))
    const pushed = await t.cli(['push', 'plan.html'])
    assert.deepEqual(pushed.json.comments, { open: 3 })
    const reply = await t.cli(['reply', one, '压成一句，只留结论'])
    assert.deepEqual([reply.code, reply.json.state, reply.json.remaining], [0, 'done', 2])
    const seen = (await list(id)).comments.find((c: any) => c.id === one)
    assert.deepEqual([seen.state, seen.text, seen.line, seen.notes.map((n: any) => n.author)], ['done', 'changed', 3, ['user', 'ai']])
    assert.equal(seen.change.parts.filter(([k]: any) => k !== 'cut').map(([, x]: any) => x).join(''), '收入增长。')

    // 不满意就回复，要再交一次 AI 才能看到
    await t.api('POST', `/comments/${one}/replies`, { text: '把数字也写上' })
    assert.deepEqual((await t.cli(['comments', id])).json.comments.map((c: any) => c.id), [all, two])
    assert.equal((await t.cli(['reply', one, '改好了'])).error.code, 'NOT_OPEN')
    await t.api('POST', `/documents/${id}/comments/submit`)
    assert.deepEqual((await t.cli(['comments', id])).json.comments.find((c: any) => c.id === one).notes.map((n: any) => n.text), ['太啰嗦，压成一句', '压成一句，只留结论', '把数字也写上'])

    for (const c of [one, two, all]) await t.cli(['reply', c, '-'], '好了')
    await t.api('PUT', `/comments/${one}`, { closed: true })
    assert.deepEqual((await list(id)).comments.map((c: any) => c.state), ['done', 'closed', 'done'])
    assert.equal((await t.cli(['reply', one, '再改改'])).error.code, 'NOT_OPEN')
    await t.api('PUT', `/comments/${one}`, { closed: false })
    assert.equal((await list(id)).comments[1].state, 'done')
  })

  it('AI 等着时，用户点“交给 AI”它就收到；用户说可以了就结束', async () => {
    const id = await save(page('<p>内容</p>'))
    const waiting = t.cli(['comments', id, '--wait', '--timeout', '30'])
    for (let i = 0; i < 100 && (await list(id)).agent !== 'waiting'; i++) await sleep(50)
    const c = await add(id, '改一下', pick('内容', 1))
    assert.equal((await list(id)).agent, 'waiting')
    await t.api('POST', `/documents/${id}/comments/submit`)
    const got = await waiting
    assert.deepEqual([got.code, got.json.comments[0].id, got.json.finished], [0, c, false])
    await t.cli(['reply', c, '改了'])
    const again = t.cli(['comments', id, '--wait', '--timeout', '30'])
    for (let i = 0; i < 100 && (await list(id)).agent !== 'waiting'; i++) await sleep(50)
    await t.api('POST', `/documents/${id}/comments/finish`)
    assert.deepEqual([(await again).json.finished, (await list(id)).comments[0].state, (await list(id)).agent], [true, 'closed', ''])
    const late = await t.cli(['comments', id, '--wait', '--timeout', '1'])
    assert.deepEqual([late.code, late.error.code], [8, 'TIMEOUT'])
  })

  it('网页上改过内容时，提醒 AI 先取回', async () => {
    writeFileSync(join(t.home, 'stale.html'), page('<p>本地</p>'))
    const { id } = (await t.cli(['push', 'stale.html'])).json
    await save(page('<p>网页上改过</p>'), id)
    await add(id, '看看', pick('改过', 1))
    await t.api('POST', `/documents/${id}/comments/submit`)
    const r = await t.cli(['comments', 'stale.html'])
    assert.equal(r.json.stale, true)
    assert.match(r.json.next, new RegExp(`aipage get ${id} -o stale.html --force`))
  })

  it('AI 不能提意见、关闭或删除，也看不到别人的评论', async () => {
    const id = await save(page('<p>内容</p>'))
    const c = await add(id, '改', pick('内容', 1))
    const asAi = (method: string, path: string, body?: object) => fetch(`${t.url}/api/v1${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
    for (const [method, path, body] of [['PUT', `/comments/${c}`, { closed: true }], ['DELETE', `/comments/${c}`], ['POST', `/documents/${id}/comments`, { text: 'x' }], ['POST', `/documents/${id}/comments/finish`]] as const) {
      const r = await asAi(method, path, body)
      assert.deepEqual([r.status, ((await r.json()) as any).error.code], [403, 'USER_ONLY'])
    }
    const hosted = await setup({}, { BASE_URL: HOSTED })
    try {
      await hosted.login()
      const doc = (await hosted.api('POST', '/documents', { html: page('<p>内容</p>') })).json.id
      const own = (await hosted.api('POST', `/documents/${doc}/comments`, { text: '改' })).json.id
      const other = hosted.browser()
      await other.login('/', USERS.li)
      for (const [method, path] of [['GET', `/documents/${doc}/comments`], ['PUT', `/comments/${own}`], ['DELETE', `/comments/${own}`]] as const) assert.equal((await other.api(method, path, method === 'PUT' ? { closed: true } : undefined)).status, 404)
      hosted.jar.clear()
      assert.equal((await hosted.api('GET', `/documents/${doc}/comments`)).status, 401)
    } finally {
      hosted.close()
    }
  })

  it('原文删掉后评论还在，恢复原文后又能找到；删除文档时一起删掉', async () => {
    const id = await save(page('<p>第一段内容</p>\n<p>会被删掉的一段</p>\n<p>第三段内容</p>'))
    const c = await add(id, '这里不对', pick('会被删掉的一段', 2))
    await save(page('<p>第一段内容</p>\n<p>第三段内容</p>'), id)
    assert.deepEqual((await list(id)).comments.map((x: any) => [x.id, x.text, x.line]), [[c, 'gone', 0]])
    await save(page('<p>第一段内容</p>\n<p>第三段内容</p>\n<p>会被删掉的一段</p>'), id)
    assert.deepEqual((await list(id)).comments.map((x: any) => [x.text, x.line]), [['kept', 3]])
    await t.api('DELETE', `/documents/${id}`)
    assert.equal(t.store.comments(id).length, 0)
  })

  it('切换写作方式后评论跟着走，切回来也在', async () => {
    const id = await save(page('<h1>结论</h1>\n<p>今年收入增长四成，主要来自华东。</p>\n<ul><li>成本下降</li><li>人员持平</li></ul>'))
    await add(id, '写具体', pick('主要来自华东', 2))
    await add(id, '降了多少', pick('成本下降', 3))
    const kept = async () => (await list(id)).comments.map((x: any) => [x.notes[0].text, x.text])
    assert.equal((await t.api('POST', `/documents/${id}/mode`, { mode: 'free' })).status, 200)
    assert.deepEqual(await kept(), [['写具体', 'kept'], ['降了多少', 'kept']])
    assert.equal((await t.api('POST', `/documents/${id}/mode`, { mode: 'feishu' })).status, 200)
    assert.deepEqual(await kept(), [['写具体', 'kept'], ['降了多少', 'kept']])
  })

  it('换配色不影响评论；圈选时内容已经更新会提示刷新', async () => {
    const id = await save(page('<p>内容甲</p>\n<p>内容乙</p>'))
    await add(id, '改', pick('内容乙', 2))
    const { version } = await list(id)
    await t.api('PUT', `/documents/${id}/palette`, { palette: 'sunset' })
    assert.equal((await list(id)).comments[0].text, 'kept')
    const late = await t.api('POST', `/documents/${id}/comments`, { text: '改', pick: pick('内容甲', 1), version })
    assert.deepEqual([late.status, late.error.code], [409, 'OUTDATED'])
    assert.equal((await t.api('POST', `/documents/${id}/comments`, { text: '  ' })).status, 400)
  })

  it('行号只出现在阅读页，不进导出的文件', async () => {
    const id = await save(page('\n<p>内容</p>\n<ul><li>甲</li></ul>'))
    const [read, out, raw] = [await (await t.request(`/d/${id}/`)).text(), (await t.api('GET', `/documents/${id}/export`)).text, await (await t.request(`/d/${id}/raw`)).text()]
    assert.match(read, /<h1 data-source-line="1">测试<\/h1>[\s\S]*<p data-source-line="2">内容<\/p><ul><li data-source-line="3">/)
    assert.doesNotMatch(out + raw, /data-source-line=/)
  })

  it('转成飞书文档时提醒还有没处理完的评论，但不阻止', async () => {
    const f = await setup()
    try {
      await f.login()
      const id = (await f.api('POST', '/documents', { html: page('<p>内容</p>') })).json.id
      await f.api('POST', `/documents/${id}/comments`, { text: '改一下' })
      const done = await f.publish(id)
      assert.deepEqual([done.json.cloud.state, done.json.comments], ['ready', { draft: 1 }])
      const html = await (await f.request(`/d/${id}/`)).text()
      assert.match(html, /publish-comments/)
      // 评论不进飞书文档
      assert.doesNotMatch(JSON.stringify([...f.mock.docs?.values?.() ?? []]), /改一下/)
    } finally {
      f.close()
    }
  })

  it('自由排版的框架只能拿到圈选脚本，看不到评论内容', async () => {
    const id = await save(page('<p>内容</p>', '<title>页</title><meta name="mode" content="free">'))
    await add(id, '机密的意见', pick('内容', 1))
    const r = await t.request(`/d/${id}/raw?review`)
    const html = await r.text()
    assert.match(html, /<script src="\/static\/marker\.js" data-frame>[\s\S]*<p data-source-line="1">内容/)
    assert.doesNotMatch(html, /机密的意见/)
    assert.match(r.headers.get('content-security-policy')!, /^sandbox (?!.*allow-same-origin)/)
  })

  it('几千段的长文档，保存和取评论都很快', async () => {
    const body = (tail: string) => Array.from({ length: 4000 }, (_, i) => `<p>第 ${i} 段，讲第 ${i * 7} 件事情，内容各不相同。</p>`).join('\n') + tail
    const id = await save(page(body('')))
    for (let i = 0; i < 40; i++) await add(id, `意见 ${i}`, pick(`第 ${i * 90} 段`, i * 90 + 1))
    const started = performance.now()
    await save(page(`<p>开头加一段</p>\n${body('<p>结尾加一段</p>')}`), id)
    const { comments } = await list(id)
    assert.ok(comments.every((c: any, i: number) => c.text === 'kept' && c.line === i * 90 + 2))
    assert.ok(performance.now() - started < 3000, `用了 ${performance.now() - started} 毫秒`)
  })
})

describe('取回飞书里的评论', () => {
  const start = async (options: object = {}) => {
    const t = await setup(options)
    await t.login()
    const { id } = (await t.api('POST', '/documents', { html: page('<p>收入增长四成</p>\n<p>第二段讲收入增长的原因</p>\n<p>第三段</p>') })).json
    const cloud = (await t.publish(id)).json.cloud.url.split('/').pop()
    const block = (n: number) => t.mock.outline(cloud)[n]!.block_id
    const list = async () => (await t.api('GET', `/documents/${id}/comments`)).json.comments
    return { t, id, cloud, block, list, pull: () => t.api('POST', `/documents/${id}/comments/pull`) }
  }

  it('先放进草稿，位置对得上；用户交给 AI 之后 AI 才看得到', async () => {
    const { t, id, cloud, block, list, pull } = await start()
    try {
      // 两段里都有“收入增长”，要对应到被评论的那一段
      t.mock.comment(cloud, block(1), '收入增长', '原因写具体一点')
      t.mock.remarks.push({ doc: cloud, comment_id: 'whole', quote: '', is_whole: true, replies: ['整体不错', '再短一点'] }, { doc: cloud, comment_id: 'old', quote: '第三段', is_solved: true, replies: ['已经解决'] })
      assert.equal((await pull()).json.pulled, 2)
      const [whole, part] = await list()
      assert.deepEqual([whole.kind, whole.notes.map((n: any) => [n.text, n.from])], ['page', [['整体不错', 'feishu'], ['再短一点', 'feishu']]])
      assert.deepEqual([part.quote, part.line, part.state, part.notes[0].text], ['收入增长', 2, 'draft', '原因写具体一点'])
      assert.deepEqual((await t.cli(['comments', id])).json.comments, [])

      // 不要的删掉，以后不会再取回；飞书里有新回复时再取一次
      await t.api('DELETE', `/comments/${whole.id}`)
      assert.equal((await pull()).json.pulled, 0)
      await t.api('POST', `/documents/${id}/comments/submit`)
      const tasks = (await t.cli(['comments', id])).json.comments
      assert.deepEqual(tasks.map((x: any) => [x.quote, x.lines, x.notes[0].from]), [['收入增长', [2], 'feishu']])
      await t.cli(['reply', part.id, '写了三条原因'])
      t.mock.remarks[0]!.replies.push('还差一条')
      assert.equal((await pull()).json.pulled, 1)
      const [again] = await list()
      assert.deepEqual([again.state, again.notes.map((n: any) => n.text)], ['draft', ['原因写具体一点', '写了三条原因', '还差一条']])
    } finally {
      t.close()
    }
  })

  it('评论在图上时对应到那张图', async () => {
    const t = await setup()
    try {
      await t.login()
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><text>一</text></svg>'
      const { id } = (await t.api('POST', '/documents', { html: page(`<p>字</p>\n${svg}\n<chart title="收入">a,b\n甲,1</chart>`) })).json
      const cloud = (await t.publish(id)).json.cloud.url.split('/').pop()
      t.mock.commentOn(cloud, t.mock.outline(cloud).filter((b) => b.block_type === 27)[1]!.block_id, '颜色太浅')
      assert.equal((await t.api('POST', `/documents/${id}/comments/pull`)).json.pulled, 1)
      const [c] = (await t.api('GET', `/documents/${id}/comments`)).json.comments
      assert.deepEqual([c.kind, c.label, c.line], ['block', '图：收入', 3])
    } finally {
      t.close()
    }
  })

  it('应用没有开通这项权限时，登录和发布照常，只在取评论时提示去开通', async () => {
    const { DEFAULT_SCOPES } = await import('../src/feishu/app.ts')
    const { t, pull } = await start({ scopes: DEFAULT_SCOPES.filter((s) => s !== 'docs:document.comment:read') })
    try {
      const r = await pull()
      assert.deepEqual([r.status, r.error.code], [409, 'MISSING_PERMISSION'])
      assert.match(r.error.message, /读取飞书文档的评论/)
      assert.match(r.error.link, /^https?:/)
    } finally {
      t.close()
    }
  })
})

