import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { canonical } from '../src/feishu/snapshot.ts'
import { page, setup } from './helpers.ts'

type T = Awaited<ReturnType<typeof setup>>

const random = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return seed / 0x7fffffff
}

describe('局部更新飞书文档', () => {
  let t: T
  before(async () => {
    t = await setup()
    await t.login()
  })
  after(() => t.close())

  const create = async (body: string, head?: string): Promise<{ id: string; cloud: string }> => {
    const { id } = (await t.api('POST', '/documents', { html: page(body, head) })).json
    const done = await t.publish(id)
    assert.equal(done.json.cloud.state, 'ready', done.text)
    return { id, cloud: done.json.cloud.url.split('/').pop() }
  }
  const change = (id: string, body: string, head?: string) => t.api('PUT', `/documents/${id}`, { html: page(body, head) })
  const update = async (id: string, options: object = {}) => {
    const done = await t.publish(id, options)
    assert.equal(done.json.cloud?.state, 'ready', done.text)
    return done.json.cloud
  }
  const preview = async (id: string, options: object = {}) => (await t.api('POST', `/documents/${id}/publish`, { preview: true, ...options })).json.plan
  const words = (b: any): string => (Object.values<any>(b).find((v) => v?.elements)?.elements ?? []).map((e: any) => e.text_run?.content ?? '').join('')
  const texts = (cloud: string) => t.mock.outline(cloud).map(words).filter(Boolean)
  const blockOf = (cloud: string, text: string) => t.mock.outline(cloud).find((b) => words(b).includes(text))!
  /** 飞书里的文字改成别的 */
  const retype = (cloud: string, text: string, next: string) => {
    const { block_id } = blockOf(cloud, text)
    t.mock.edit(cloud, (blocks) => {
      const body = Object.values<any>(blocks.get(block_id)!).find((v) => v?.elements)
      body.elements = [{ text_run: { content: next } }]
    })
  }

  it('只改变了的段落，其他块原样不动，评论都留着', async () => {
    const { id, cloud } = await create('<h1>背景</h1><p>第一段说明收入增长了四成。</p><p>第二段说明成本。</p><ul><li>要点一</li><li>要点二</li></ul>')
    const ids = new Map(t.mock.outline(cloud).map((b) => [words(b), b.block_id]))
    const [a, b, c] = [t.mock.comment(cloud, ids.get('第一段说明收入增长了四成。')!, '收入增长'), t.mock.comment(cloud, ids.get('第二段说明成本。')!, '成本'), t.mock.comment(cloud, ids.get('要点二')!, '要点二')]
    const calls = t.mock.calls.length
    await change(id, '<h1>背景</h1><p>第一段说明今年收入增长了五成。</p><p>新插入的一段。</p><p>第二段说明成本。</p><ul><li>要点一</li><li>要点二</li><li>要点三</li></ul>')
    assert.deepEqual(await preview(id), { edited: 1, added: 2, removed: 0, comments: 0, kept: [], conflicts: [] })
    await update(id)
    assert.deepEqual(texts(cloud), ['背景', '第一段说明今年收入增长了五成。', '新插入的一段。', '第二段说明成本。', '要点一', '要点二', '要点三'])
    for (const [text, old] of ids) if (!text.startsWith('第一段')) assert.equal(blockOf(cloud, text).block_id, old)
    assert.equal(blockOf(cloud, '第一段').block_id, ids.get('第一段说明收入增长了四成。'))
    assert.deepEqual(t.mock.comments(cloud), { [a]: '收入增长', [b]: '成本', [c]: '要点二' })
    assert.ok(!t.mock.calls.slice(calls).some((x) => x.startsWith('DELETE')))
  })

  it('飞书里的修改会保留；只有同一段两边都改了才问', async () => {
    const { id, cloud } = await create('<p>甲段原文</p><p>乙段原文</p><p>丙段原文</p>')
    retype(cloud, '甲段', '甲段被同事改过')
    t.mock.edit(cloud, (blocks) => {
      const root = blocks.get(cloud)!
      blocks.set('extra', { block_id: 'extra', block_type: 2, parent_id: cloud, children: [], text: { elements: [{ text_run: { content: '同事加的一段' } }], style: {} } })
      root.children.splice(1, 0, 'extra')
    })
    await change(id, '<p>甲段原文</p><p>乙段改了</p><p>丙段原文</p>')
    assert.deepEqual((await preview(id)).kept, [{ how: 'edited', text: '甲段被同事改过' }, { how: 'added', text: '同事加的一段' }])
    await update(id)
    assert.deepEqual(texts(cloud), ['甲段被同事改过', '同事加的一段', '乙段改了', '丙段原文'])

    await change(id, '<p>甲段这里也改了</p><p>乙段改了</p>')
    retype(cloud, '丙段', '丙段被同事改过')
    const asked = await t.publish(id)
    assert.deepEqual([asked.status, asked.error.code], [409, 'CLOUD_CHANGED'])
    assert.deepEqual((asked.error as any).conflicts.map((c: any) => [c.why, c.here, c.there]), [['edited', '甲段这里也改了', '甲段被同事改过'], ['edited', '', '丙段被同事改过']])
    assert.deepEqual(texts(cloud), ['甲段被同事改过', '同事加的一段', '乙段改了', '丙段被同事改过'])
    // 逐处选择：甲用这里的，丙保留飞书的
    const [first, second] = (asked.error as any).conflicts
    await update(id, { choices: { [first.id]: 'here', [second.id]: 'feishu' } })
    assert.deepEqual(texts(cloud), ['甲段这里也改了', '同事加的一段', '乙段改了', '丙段被同事改过'])
  })

  it('选了保留飞书的，不会反复问；再改这一段时才会再问', async () => {
    const { id, cloud } = await create('<p>原文一二三</p><p>别的内容</p>')
    retype(cloud, '原文', '飞书改的')
    await change(id, '<p>这里改的原文</p><p>别的内容</p>')
    await update(id, { use: 'feishu' })
    assert.deepEqual(texts(cloud), ['飞书改的', '别的内容'])
    await change(id, '<p>这里改的原文</p><p>别的内容变了</p>')
    assert.deepEqual((await preview(id)).conflicts, [])
    await update(id)
    assert.deepEqual(texts(cloud), ['飞书改的', '别的内容变了'])
    await change(id, '<p>这里又改的原文</p><p>别的内容变了</p>')
    assert.equal((await t.publish(id)).error?.code, 'CLOUD_CHANGED')
    await update(id, { use: 'here' })
    assert.deepEqual(texts(cloud), ['这里又改的原文', '别的内容变了'])
  })

  it('飞书里删掉的段落不会自己回来；两边改成一样时不算冲突', async () => {
    const { id, cloud } = await create('<p>甲段内容</p><p>乙段内容</p><p>丙段内容</p>')
    const gone = blockOf(cloud, '乙段').block_id
    t.mock.edit(cloud, (blocks) => {
      const root = blocks.get(cloud)!
      root.children = root.children.filter((c) => c !== gone)
      blocks.delete(gone)
    })
    retype(cloud, '丙段', '丙段新内容')
    await change(id, '<p>甲段新的</p><p>乙段内容</p><p>丙段新内容</p>')
    assert.deepEqual((await preview(id)).kept, [{ how: 'removed', text: '乙段内容' }])
    await update(id)
    assert.deepEqual(texts(cloud), ['甲段新的', '丙段新内容'])
  })

  it('表格改格子、增删行列时，其他格子的评论还在', async () => {
    const row = (...cells: string[]) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`
    const { id, cloud } = await create(`<table>${row('区域', '收入')}${row('华东', '120')}${row('华南', '80')}</table>`)
    const c = t.mock.comment(cloud, blockOf(cloud, '80').block_id, '80')
    const table = () => {
      const all = new Map(t.mock.outline(cloud).map((b) => [b.block_id, b]))
      const found = [...all.values()].find((b) => b.block_type === 31)!
      const cells = found.children.map((k) => all.get(k)!.children.map((x) => words(all.get(x))).join('/'))
      const cols = found.table.property.column_size
      return Array.from({ length: cells.length / cols }, (_, i) => cells.slice(i * cols, (i + 1) * cols).join('|'))
    }
    await change(id, `<table>${row('区域', '收入')}${row('华东', '135')}${row('华北', '<ul><li>66</li></ul>')}${row('华南', '80')}</table>`)
    await update(id)
    assert.deepEqual(table(), ['区域|收入', '华东|135', '华北|66', '华南|80'])
    await change(id, `<table>${row('区域', '负责人', '收入')}${row('华东', '待定', '135')}${row('华北', '待定', '<ul><li>66</li></ul>')}${row('华南', '待定', '80')}</table>`)
    await update(id)
    assert.deepEqual(table(), ['区域|负责人|收入', '华东|待定|135', '华北|待定|66', '华南|待定|80'])
    await change(id, `<table>${row('区域', '负责人', '收入')}${row('华南', '待定', '80')}</table>`)
    await update(id)
    assert.deepEqual([table(), t.mock.comments(cloud)], [['区域|负责人|收入', '华南|待定|80'], { [c]: '80' }])
  })

  it('电子表格和多维表格在这里没改就不碰；改了而别人也填过数据时先问', async () => {
    const sheet = (n: number) => `<table type="sheet"><tr><th>月份</th><th>收入</th></tr><tr><td>一月</td><td>${n}</td></tr></table>`
    const base = '<table type="base"><tr><th>任务</th><th type="select">状态</th></tr><tr><td>联调</td><td>进行中</td></tr></table>'
    const { id, cloud } = await create(`<p>说明文字</p>${sheet(1)}${base}`)
    const token = () => t.mock.outline(cloud).find((b) => b.block_type === 30)!.sheet.token.split('_')[0]
    const [before, baseToken] = [token(), t.mock.outline(cloud).find((b) => b.block_type === 18)!.bitable.token]
    t.mock.sheets.get(before)!.values = [['月份', '收入'], ['一月', 999]]
    await change(id, `<p>说明文字改了</p>${sheet(1)}${base}`)
    await update(id)
    assert.deepEqual([token(), t.mock.sheets.get(before)!.values[1]], [before, ['一月', 999]])
    await change(id, `<p>说明文字改了</p>${sheet(2)}${base}`)
    assert.equal((await t.publish(id)).error?.code, 'CLOUD_CHANGED')
    await update(id, { use: 'here' })
    assert.notEqual(token(), before)
    assert.deepEqual(t.mock.sheets.get(token())!.values[1], ['一月', 2])
    assert.equal(t.mock.outline(cloud).find((b) => b.block_type === 18)!.bitable.token, baseToken)
    // 没人动过时直接更新
    await change(id, `<p>说明文字改了</p>${sheet(3)}${base}`)
    await update(id)
    assert.deepEqual(t.mock.sheets.get(token())!.values[1], ['一月', 3])
  })

  it('图片换了内容就在原来的块里替换，没换的不重新上传；分栏改比例后不会误报有人改过', async () => {
    const svg = (text: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><text x="2" y="14">${text}</text></svg>`
    const grid = (a: number, left: string) => `<grid><column width-ratio="${a}"><p>${left}</p></column><column width-ratio="${1 - a}"><p>右栏</p></column></grid>`
    const { id, cloud } = await create(`${svg('甲')}<p>说明</p>${svg('乙')}${grid(0.4, '左栏')}`)
    const images = () => t.mock.outline(cloud).filter((b) => b.block_type === 27).map((b) => [b.block_id, b.image.token])
    const before = images()
    await change(id, `${svg('甲')}<p>说明</p>${svg('乙改了')}${grid(0.5, '左栏改了')}`)
    await update(id)
    const now = images()
    assert.deepEqual([now[0], now[1]![0]], [before[0], before[1]![0]])
    assert.notEqual(now[1]![1], before[1]![1])
    assert.deepEqual(t.mock.outline(cloud).filter((b) => b.block_type === 25).map((b) => b.grid_column.width_ratio), [50, 50])
    await change(id, `${svg('甲')}<p>说明</p>${svg('乙改了')}${grid(0.5, '左栏改了')}<!-- 没有变化 -->`)
    assert.deepEqual((await preview(id)).kept, [])
  })

  it('标题重建后，没改过的段落里的跳转链接也会更新', async () => {
    const { id, cloud } = await create('<h1 id="end">结尾</h1><p>见<a href="#end">结尾</a></p>')
    const link = () => decodeURIComponent(blockOf(cloud, '见').text.elements.at(-1).text_run.text_element_style.link.url).split('#')[1]
    assert.equal(link(), blockOf(cloud, '结尾').block_id)
    await change(id, '<h2 id="end">结尾</h2><p>见<a href="#end">结尾</a></p>')
    await update(id)
    assert.equal(link(), t.mock.outline(cloud).find((b) => b.block_type === 4)!.block_id)
  })

  it('评论的那几个字被改写后，评论落在改写后的文字上；整段删掉时提前说明会丢几条', async () => {
    const { id, cloud } = await create('<p>我们预计在下个季度完成全部迁移工作。</p><p>另一段内容</p>')
    const c = t.mock.comment(cloud, blockOf(cloud, '我们').block_id, '下个季度')
    await change(id, '<p>我们预计在<strong>三月底</strong>完成全部迁移工作。</p><p>另一段内容</p>')
    await update(id)
    assert.deepEqual(t.mock.comments(cloud), { [c]: '三月底' })
    await change(id, '<p>另一段内容</p>')
    assert.deepEqual([(await preview(id)).removed, (await preview(id)).comments], [1, 1])
  })

  it('改过的段落里引用了找不到的飞书文档，也能更新，评论还在', async () => {
    const { id, cloud } = await create('<p>第一段文字</p><p>第二段文字</p>')
    const c = t.mock.comment(cloud, blockOf(cloud, '第一段').block_id, '第一段')
    const cite = '<cite type="doc" href="https://a.feishu.cn/wiki/GoneGoneGone">某篇</cite>'
    await change(id, `<p>第一段文字，见${cite}</p><p>第二段文字</p>`)
    assert.deepEqual((await update(id)).notes, ['第 1 行引用的文档「某篇」飞书识别不了，已改成普通链接'])
    assert.deepEqual([texts(cloud), t.mock.comments(cloud)], [['第一段文字，见某篇', '第二段文字'], { [c]: '第一段' }])
    // 改别的段落时不会再动它，也不会误报飞书里有人改过
    await change(id, `<p>第一段文字，见${cite}</p><p>第二段改了</p>`)
    assert.deepEqual(await preview(id), { edited: 1, added: 0, removed: 0, comments: 0, kept: [], conflicts: [] })
    assert.equal((await update(id)).notes, undefined)
    assert.deepEqual(texts(cloud), ['第一段文字，见某篇', '第二段改了'])
  })

  it('一次新增很多画板时分批写入', async () => {
    const { id, cloud } = await create('<p>开头</p><p>结尾</p>')
    await change(id, `<p>开头</p>${'<whiteboard>graph LR</whiteboard>'.repeat(7)}<p>结尾</p>`)
    await update(id)
    assert.deepEqual(t.mock.outline(cloud).map((b) => b.block_type), [2, ...Array(7).fill(43), 2])
  })

  it('中途失败后撤掉写了一半的内容，重试能接着完成，不用再选一次', async () => {
    for (const step of ['descendant', 'batch_update', 'batch_delete']) {
      const { id, cloud } = await create('<p>第一段文字</p><p>第二段文字</p><p>第三段文字</p>')
      const c = t.mock.comment(cloud, blockOf(cloud, '第一段').block_id, '第一段')
      await change(id, '<p>第一段文字改了</p><blockquote><p>插入的引用</p></blockquote><p>第三段文字</p>')
      t.mock.broken.add(step)
      assert.equal((await t.publish(id)).json.cloud.state, 'failed', step)
      t.mock.broken.clear()
      if (step !== 'batch_delete') assert.ok(!texts(cloud).includes('插入的引用'), step)
      assert.deepEqual((await preview(id)).conflicts, [], step)
      await update(id)
      assert.deepEqual([texts(cloud), t.mock.comments(cloud)], [['第一段文字改了', '插入的引用', '第三段文字'], { [c]: '第一段' }], step)
    }
  })

  it('撤不掉的多余内容会记下来，下次更新时先删掉', async () => {
    const { id, cloud } = await create('<p>第一段文字</p><ul><li>要点一</li></ul>')
    await change(id, '<p>第一段文字</p><p>新增一段</p><ul><li>要点一<ul><li>里层新增</li></ul></li></ul>')
    // 写完新内容后，后面的写入和撤销都失败
    t.mock.broken.add('batch_delete')
    t.mock.broken.add('batch_update')
    await change(id, '<p>第一段文字改了</p><p>新增一段</p><ul><li>要点一<ul><li>里层新增</li></ul></li></ul>')
    assert.equal((await t.publish(id)).json.cloud.state, 'failed')
    t.mock.broken.clear()
    assert.ok(texts(cloud).includes('里层新增'))
    await update(id)
    assert.deepEqual(texts(cloud), ['第一段文字改了', '新增一段', '要点一', '里层新增'])
  })

  it('升级前发布的文档没有记录：没人动过就按内容更新，动过就先问', async () => {
    const make = async () => {
      const made = await create('<h1>标题</h1><p>第一段文字</p><p>第二段文字</p><ul><li>要点</li></ul>')
      t.store.saveSnapshot(made.id, made.cloud, undefined)
      return made
    }
    const quiet = await make()
    const kept = blockOf(quiet.cloud, '第二段').block_id
    await change(quiet.id, '<h1>标题</h1><p>第一段文字改了</p><p>第二段文字</p><ul><li>要点</li></ul>')
    assert.deepEqual(await preview(quiet.id), { edited: 1, added: 0, removed: 0, comments: 0, kept: [], conflicts: [] })
    await update(quiet.id)
    assert.deepEqual([texts(quiet.cloud), blockOf(quiet.cloud, '第二段').block_id], [['标题', '第一段文字改了', '第二段文字', '要点'], kept])

    const busy = await make()
    retype(busy.cloud, '第二段', '同事改的第二段')
    await change(busy.id, '<h1>标题</h1><p>第一段文字改了</p><p>第二段文字</p><ul><li>要点</li></ul>')
    const asked = await t.publish(busy.id)
    assert.deepEqual((asked.error as any).conflicts.map((c: any) => c.why), ['unsure', 'unsure'])
    await update(busy.id, { use: 'here' })
    assert.deepEqual(texts(busy.cloud), ['标题', '第一段文字改了', '第二段文字', '要点'])
  })

  it('随机改动后，结果和重新发布一篇完全一样，没改的段落保留评论', async () => {
    const rand = random(Number(process.env.SEED ?? 11))
    const pick = <X>(list: X[]): X => list[Math.floor(rand() * list.length)]!
    let serial = 0
    const say = () => `第${++serial}句${Array.from({ length: 3 + Math.floor(rand() * 9) }, () => pick([...'收入成本利润增长下降华东华南产品研发市场'])).join('')}`
    type Part = { kind: string; words: string[]; look?: string }
    const kinds = ['p', 'p', 'p', 'h1', 'h2', 'ul', 'ol', 'table', 'callout', 'grid', 'quote', 'code', 'todo', 'bold']
    const part = (): Part => {
      const kind = pick(kinds)
      return { kind, words: Array.from({ length: kind === 'table' ? 6 : kind === 'grid' ? 2 : ['ul', 'ol', 'callout', 'quote', 'todo'].includes(kind) ? 1 + Math.floor(rand() * 3) : 1 }, say) }
    }
    const draw = ({ kind, words: w, look }: Part): string => {
      switch (kind) {
        case 'ul': case 'ol': return `<${kind}>${w.map((x, i) => (i === 1 ? '' : `<li>${x}${i === 0 && w[1] ? `<ul><li>${w[1]}</li></ul>` : ''}</li>`)).join('')}</${kind}>`
        case 'table': return `<table>${Array.from({ length: w.length / 2 }, (_, r) => `<tr><td>${w[r * 2]}</td><td>${w[r * 2 + 1]}</td></tr>`).join('')}</table>`
        case 'callout': return `<callout emoji="💡" background-color="${look ?? 'light-blue'}">${w.map((x) => `<p>${x}</p>`).join('')}</callout>`
        case 'quote': return `<blockquote>${w.map((x) => `<p>${x}</p>`).join('')}</blockquote>`
        case 'grid': return `<grid>${w.map((x) => `<column width-ratio="0.5"><p>${x}</p></column>`).join('')}</grid>`
        case 'code': return `<pre lang="js"><code>${w[0]}</code></pre>`
        case 'todo': return w.map((x, i) => `<checkbox done="${i % 2 ? 'true' : 'false'}">${x}</checkbox>`).join('')
        case 'bold': return `<p>${w[0]!.slice(0, 3)}<strong>${w[0]!.slice(3)}</strong></p>`
        case 'p': return `<p${look ? ` align="${look}"` : ''}>${w[0]}</p>`
      }
      return `<${kind}>${w[0]}</${kind}>`
    }
    const mutate = (parts: Part[]): Part[] => parts.flatMap((p) => {
      const dice = rand()
      if (dice < 0.1) return []
      if (dice < 0.2) return [part(), p]
      if (dice < 0.3) return [{ ...p, words: p.words.map((w, i) => (i === 0 ? `${w}改` : w)) }]
      if (dice < 0.36) return [{ ...p, words: p.words.map(say) }]
      if (dice < 0.42) return [{ ...p, look: p.kind === 'callout' ? 'light-red' : p.kind === 'p' ? 'center' : p.look }]
      if (dice < 0.5 && p.kind === 'table') return [{ ...p, words: [...p.words.slice(0, 2), say(), say(), ...p.words.slice(2)] }]
      if (dice < 0.56 && p.kind === 'table') return [{ ...p, words: p.words.slice(2) }]
      if (dice < 0.6 && p.words.length > 1 && !['table', 'grid'].includes(p.kind)) return [{ ...p, words: p.words.slice(1) }]
      return [p]
    })
    /** 去掉 ID 后的完整结构 */
    const structure = (cloud: string) => {
      const all = new Map([...t.mock.docs.get(cloud)!.blocks])
      const visit = (id: string): unknown => {
        const { block_id, parent_id, children, block_type, ...own } = structuredClone(all.get(id)!) as any
        const body = Object.values<any>(own).find((v) => v?.elements)
        return [block_type, body ? [canonical(body.elements), body.style?.align ?? 1, body.style?.done ?? false, body.style?.background_color ?? ''] : own, children.map(visit)]
      }
      return all.get(cloud)!.children.map(visit)
    }

    for (let round = 0; round < Number(process.env.ROUNDS ?? 10); round++) {
      let parts = Array.from({ length: 3 + Math.floor(rand() * 9) }, part)
      const { id, cloud } = await create(parts.map(draw).join('\n'))
      for (let step = 0; step < 3; step++) {
        const marked = new Map<string, string>()
        for (const b of t.mock.outline(cloud)) if (words(b).length > 3 && rand() < 0.3) marked.set(t.mock.comment(cloud, b.block_id, words(b).slice(0, 4)), words(b))
        const next = mutate(parts)
        const html = (list: Part[]) => list.map(draw).join('\n') || '<p>空</p>'
        await change(id, html(next))
        await update(id)
        const fresh = await create(html(next))
        assert.deepEqual(structure(cloud), structure(fresh.cloud), `第 ${round} 轮第 ${step} 步\n${html(parts)}\n→\n${html(next)}`)
        // 整块都没变的内容，评论一条不少
        const same = new Set(parts.filter((p) => next.includes(p)).flatMap((p) => p.words))
        const left = t.mock.comments(cloud)
        for (const [comment, text] of marked) if (same.has(text) && !['ol'].includes(parts.find((p) => p.words.includes(text))!.kind)) assert.equal(left[comment]?.slice(0, 4), text.slice(0, 4), `评论丢了：${text}`)
        await change(id, `${html(next)}\n<!-- 没有变化 -->`)
        assert.deepEqual(await preview(id), { edited: 0, added: 0, removed: 0, comments: 0, kept: [], conflicts: [] })
        parts = next
      }
    }
  })
})
