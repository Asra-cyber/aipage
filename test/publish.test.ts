import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import sharp from 'sharp'
import { columnName, fieldSpec } from '../src/feishu/publish.ts'
import { page, setup } from './helpers.ts'

type T = Awaited<ReturnType<typeof setup>>
const png = async (width = 40, height = 20) => new Uint8Array(await sharp({ create: { width, height, channels: 3, background: 'red' } }).png().toBuffer())

describe('转成飞书文档', () => {
  let t: T
  before(async () => {
    t = await setup()
    await t.login()
  })
  after(() => t.close())

  /** 保存、转换，返回飞书里的结果 */
  const convert = async (body: string, files: Record<string, Uint8Array> = {}) => {
    const { json: doc } = await t.api('POST', '/documents', { html: page(body) })
    for (const [ref, data] of Object.entries(files)) assert.equal((await t.api('PUT', `/documents/${doc.id}/files?ref=${encodeURIComponent(ref)}`, data)).status, 200)
    const { json } = await t.publish(doc.id)
    assert.equal(json.cloud?.state, 'ready', JSON.stringify(json))
    const cloudId = json.cloud.url.split('/').pop()
    return { id: doc.id as string, cloud: json.cloud, cloudId, remote: t.mock.docs.get(cloudId)!, blocks: t.mock.outline(cloudId) }
  }

  it('内置的「全部格式」模板能完整写入，没有遗漏', async () => {
    const { text } = await t.api('GET', '/templates/showcase?mode=feishu')
    const { json: doc } = await t.api('POST', '/documents', { html: text })
    const { json } = await t.publish(doc.id)
    assert.deepEqual([json.cloud.state, json.cloud.notes, json.cloud.outdated], ['ready', undefined, false])
    const blocks = t.mock.outline(json.cloud.url.split('/').pop())
    const seen = new Set(blocks.map((b) => b.block_type))
    for (const type of [2, 3, 4, 5, 12, 13, 14, 17, 18, 19, 22, 24, 25, 27, 30, 31, 32, 34, 43]) assert.ok(seen.has(type), `缺少块类型 ${type}`)
  })

  it('文字内容逐字写入，只给网页用的信息不会提交', async () => {
    const { blocks, remote } = await convert('<h2 id="a">标题</h2><p>第一<b>段</b> <a href="https://a.com/?q=1">链</a><latex>x^2</latex><cite type="user" user-id="ou_9">张三</cite><time datetime="2026-12-31"></time></p>')
    assert.equal(remote.title, '测试')
    const [heading, text] = blocks
    assert.equal(heading!.heading2.elements[0].text_run.content, '标题')
    assert.deepEqual(text!.text.elements.map((e: object) => Object.keys(e)[0]), ['text_run', 'text_run', 'text_run', 'text_run', 'equation', 'mention_user', 'reminder'])
    assert.equal(text!.text.elements[3].text_run.text_element_style.link.url, 'https%3A%2F%2Fa.com%2F%3Fq%3D1')
    assert.deepEqual(text!.text.elements[5].mention_user, { user_id: 'ou_9' })
    assert.equal(text!.text.elements[6].reminder.create_user_id, 'ou_me')
  })

  it('图片和附件传到对应的块里，SVG 转成 PNG', async () => {
    const { blocks } = await convert('<img src="./a.png" width="80"><svg width="30" height="10" viewBox="0 0 30 10"><rect width="30" height="10"/></svg><file src="./说明 1.txt"/>', { './a.png': await png(), './说明 1.txt': new TextEncoder().encode('hi') })
    const [image, svg] = blocks.filter((b) => b.block_type === 27)
    assert.deepEqual([image!.image.width, image!.image.height, image!.image.scale], [40, 20, 2], '原始尺寸和缩放分开记录')
    const data = t.mock.media.get(svg!.image.token)!
    assert.deepEqual([(await sharp(data.data).metadata()).format, svg!.image.width, svg!.image.scale], ['png', 60, 0.5])
    assert.deepEqual(blocks.slice(-2).map((b) => [b.block_type, b.view?.view_type ?? b.file?.name]), [[33, 1], [23, '说明 1.txt']])
  })

  it('合并单元格、分栏比例和图表', async () => {
    const { blocks } = await convert('<table><tr><td colspan="2">a</td></tr><tr><td>b</td><td>c</td></tr></table><table><tr><td rowspan="2">a</td><td>x</td></tr><tr><td>c</td></tr></table><whiteboard>graph LR\nA-->B</whiteboard>')
    const tables = blocks.filter((b) => b.block_type === 31)
    assert.deepEqual(tables.map((b) => b.merges), [[[0, 1, 0, 2]], [[0, 2, 0, 1]]])
    assert.deepEqual(t.mock.boards.get(blocks.at(-1)!.board.token), { code: 'graph LR\nA-->B', syntax: 2 })
  })

  it('电子表格先扩展再写入，多维表格替换默认字段和空记录', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => `<tr><td>${i}</td><td>=A${i + 2}*2</td></tr>`).join('')
    const { blocks } = await convert(`<table type="sheet"><tr><th>数</th><th>倍</th></tr>${rows}</table><table type="base"><tr><th>文本</th><th type="select">单选</th><th type="phone">电话</th></tr><tr><td>甲</td><td>开</td><td>+86 138-0000</td></tr></table>`)
    const sheet = t.mock.sheets.get(blocks[0]!.sheet.token.split('_')[0])!
    assert.deepEqual([sheet.rows, sheet.cols, sheet.frozen, sheet.values.length], [13, 2, 1, 13])
    assert.deepEqual(sheet.values[1], [0, { type: 'formula', text: '=A2*2' }])
    const base = t.mock.bases.get(blocks[1]!.bitable.token.split('_')[0])!
    assert.deepEqual(base.fields.map((f) => [f.field_name, f.type]), [['文本', 1], ['单选', 3], ['电话', 13]])
    assert.deepEqual(base.records.map((r) => r.fields), [{ 文本: '甲', 单选: '开', 电话: '+861380000' }])
  })

  it('长文档按接口上限分批，顺序不变', async () => {
    const list = `<ul><li>外层<ul>${Array.from({ length: 1100 }, (_, i) => `<li>子${i}</li>`).join('')}</ul></li></ul>`
    const paragraphs = Array.from({ length: 1200 }, (_, i) => `<p>段${i}</p>`).join('')
    const { blocks } = await convert(paragraphs + list + '<p>结尾</p>')
    assert.equal(blocks.length, 2302)
    assert.deepEqual([blocks[1199]!.text.elements[0].text_run.content, blocks[2300]!.bullet.elements[0].text_run.content, blocks[2301]!.text.elements[0].text_run.content], ['段1199', '子1099', '结尾'])
  })

  it('图片多于 20 张时分批', async () => {
    const { blocks } = await convert('<img src="./a.png">'.repeat(45), { './a.png': await png() })
    assert.equal(blocks.filter((b) => b.image?.token).length, 45)
  })

  it('文内链接指向飞书文档里对应的标题', async () => {
    const { blocks, cloud } = await convert('<p><a href="#end">去结尾</a></p><h1 id="end">结尾</h1>')
    const link = decodeURIComponent(blocks[0]!.text.elements[0].text_run.text_element_style.link.url)
    assert.equal(link, `${cloud.url}#${blocks[1]!.block_id}`)
  })

  it('引用的飞书文档找不到时只把那一处改成链接，其他引用和正文照常写入', async () => {
    const good = '<cite type="doc" href="https://a.feishu.cn/docx/GoodGoodGood">能打开的</cite>'
    const gone = '<cite type="doc" href="https://a.feishu.cn/wiki/GoneGoneGone">找不到的</cite>'
    const body = `<p>前</p>\n<table><tr><td>见 ${good} 和 <b>${gone}</b></td></tr></table>\n<p>再见 ${gone}</p>`
    const { blocks, cloud } = await convert(body)
    const elements = blocks.flatMap((b) => b.text?.elements ?? [])
    assert.deepEqual(elements.filter((e) => e.mention_doc).map((e) => e.mention_doc.token), ['GoodGoodGood'])
    const links = elements.filter((e) => e.text_run?.text_element_style?.link).map((e) => e.text_run)
    assert.deepEqual(links.map((x) => [x.content, decodeURIComponent(x.text_element_style.link.url), x.text_element_style.bold]), [['找不到的', 'https://a.feishu.cn/wiki/GoneGoneGone', true], ['找不到的', 'https://a.feishu.cn/wiki/GoneGoneGone', undefined]])
    assert.deepEqual(cloud.notes, ['第 2 行引用的文档「找不到的」飞书识别不了，已改成普通链接'])

    // 查不出是哪一个时全部改成链接，仍然能转换成功
    t.mock.broken.add('metas/batch_query')
    const blind = await convert(body).finally(() => t.mock.broken.clear())
    assert.ok(!blind.blocks.some((b) => b.text?.elements.some((e: any) => e.mention_doc)))
    assert.equal(blind.cloud.notes.length, 2)
  })

  it('画不出来的图保留源码，并说明是哪一处', async () => {
    const { blocks, cloud } = await convert('<p>前</p><whiteboard>语法错误</whiteboard><p>后</p>')
    assert.deepEqual(blocks.map((b) => b.block_type), [2, 14, 2])
    assert.match(cloud.notes[0], /第 1 行的图没有画成，已用代码块保留源码/)
  })

  it('SVG 画板导入为画板，画不出来时改用图片', async () => {
    const svg = (text: string) => `<whiteboard type="svg"><svg width="30" height="10" viewBox="0 0 30 10"><text>${text}</text></svg></whiteboard>`
    const { blocks, cloud } = await convert(`${svg('好')}<p>中</p>${svg('语法错误')}`)
    assert.deepEqual(blocks.map((b) => b.block_type), [43, 2, 27])
    assert.equal(t.mock.boards.get(blocks[0]!.board.token)!.syntax, 3)
    assert.ok(t.mock.media.get(blocks[2]!.image.token))
    assert.match(cloud.notes[0], /已改为图片/)
  })

  it('封面可以设置，去掉后飞书文档的封面也去掉', async () => {
    const { json: doc } = await t.api('POST', '/documents', { html: page('<p>x</p>', '<title>a</title><meta name="cover" content="./c.png">') })
    assert.deepEqual(doc.files.map((f: any) => f.ref), ['./c.png'])
    await t.api('PUT', `/documents/${doc.id}/files?ref=.%2Fc.png`, await png(200, 80))
    const { json } = await t.publish(doc.id)
    const remote = t.mock.docs.get(json.cloud.url.split('/').pop())!
    assert.ok(remote.cover)
    assert.match(await (await t.request(`/d/${doc.id}/`)).text(), /<img class="doc-cover"[^>]*><header class="article-header">/)
    await t.api('PUT', `/documents/${doc.id}`, { html: page('<p>x</p>') })
    await t.publish(doc.id)
    assert.equal(remote.cover, null)
  })

  it('超过 20 MB 的附件分片上传，不写进导出的网页', async () => {
    const big = new Uint8Array(21 * 1024 * 1024).fill(7)
    const { id, blocks } = await convert('<file src="./big.zip"></file>', { './big.zip': big })
    const { data } = t.mock.media.get(blocks[1]!.file.token)!
    assert.ok(Buffer.from(data).equals(Buffer.from(big)))
    const { text } = await t.api('GET', `/documents/${id}/export`)
    assert.ok(text.includes('文件太大，没有包含在这个网页里') && text.length < 200_000)
  })

  it('画板超过单次上限时分批写入，顺序不变', async () => {
    const calls = t.mock.calls.length
    const { cloud, blocks } = await convert(Array.from({ length: 12 }, (_, i) => `<p>第${i}张</p><whiteboard>graph LR\n  A${i} --> B</whiteboard>`).join(''))
    assert.ok(!cloud.notes?.length)
    assert.equal(t.mock.calls.slice(calls).filter((c) => /^POST .*\/descendant$/.test(c)).length, 3)
    assert.deepEqual(
      blocks.map((b) => b.text?.elements[0].text_run.content ?? t.mock.boards.get(b.board.token)!.code.match(/A\d+/)![0]),
      Array.from({ length: 12 }, (_, i) => [`第${i}张`, `A${i}`]).flat(),
    )
  })

  it('单张图片失败不影响其他内容', async () => {
    t.mock.broken.add('medias/upload_all')
    try {
      const { cloud } = await convert('<p>文字</p><img src="./a.png">', { './a.png': await png() })
      assert.match(cloud.notes[0], /图片没有写入/)
    } finally {
      t.mock.broken.clear()
    }
  })

  it('遇到限流自动重试，不会重复写入', async () => {
    t.mock.throttleOnce.add('POST /open-apis/docx/v1/documents/:id/blocks/:id/descendant')
    const { blocks } = await convert('<p>只有一段</p>')
    assert.equal(blocks.length, 1)
  })
})

describe('再次转换', () => {
  let t: T
  before(async () => {
    t = await setup()
    await t.login()
  })
  after(() => t.close())

  it('更新同一篇；没有变化时不再写入；另建时不动原来那篇', async () => {
    const { json: doc } = await t.api('POST', '/documents', { html: page('<p>一</p><p>二</p>') })
    const first = (await t.publish(doc.id)).json.cloud
    const calls = t.mock.calls.length
    assert.equal((await t.publish(doc.id)).json.cloud.url, first.url)
    assert.ok(!t.mock.calls.slice(calls).some((c) => /POST|PATCH|DELETE/.test(c)))

    const changed = await t.api('PUT', `/documents/${doc.id}`, { html: page('<p>三</p>', '<title>新标题</title>') })
    assert.equal(changed.json.cloud.outdated, true)
    assert.equal((await t.publish(doc.id)).json.cloud.url, first.url)
    const cloudId = first.url.split('/').pop()
    assert.deepEqual(t.mock.outline(cloudId).map((b) => b.text.elements[0].text_run.content), ['三'])
    assert.equal(t.mock.docs.get(cloudId)!.title, '新标题')

    const another = (await t.publish(doc.id, { as_new: true, folder: 'https://x.feishu.cn/drive/folder/FoLdErToKeN12' })).json.cloud
    assert.notEqual(another.url, first.url)
    assert.equal(t.mock.docs.get(another.url.split('/').pop())!.folder, 'FoLdErToKeN12')
  })

  it('--force 不管飞书里改了什么，整篇重写', async () => {
    const { json: doc } = await t.api('POST', '/documents', { html: page('<p>原文</p>') })
    const cloudId = (await t.publish(doc.id)).json.cloud.url.split('/').pop()
    t.mock.edit(cloudId, (blocks) => ([...blocks.values()][1]!.text.elements[0].text_run.content = '飞书里改过'))
    assert.equal((await t.publish(doc.id, { force: true })).json.cloud.state, 'ready')
    assert.deepEqual(t.mock.outline(cloudId).map((b) => b.text.elements[0].text_run.content), ['原文'])
  })

  it('更新中途失败时，飞书文档保持原来的内容', async () => {
    const { json: doc } = await t.api('POST', '/documents', { html: page('<p>原文</p>') })
    const cloudId = (await t.publish(doc.id)).json.cloud.url.split('/').pop()
    await t.api('PUT', `/documents/${doc.id}`, { html: page('<p>新内容</p><table><tr><td colspan="2">a</td></tr></table>') })
    t.mock.broken.add('batch_update')
    const failed = await t.publish(doc.id)
    t.mock.broken.clear()
    assert.equal(failed.json.cloud.state, 'failed')
    assert.deepEqual(t.mock.outline(cloudId).map((b) => b.text.elements[0].text_run.content), ['原文'])
    assert.equal((await t.publish(doc.id, { force: true })).json.cloud.state, 'ready')
  })

  it('第一次就失败时，重试会写完那篇，不会留下两篇', async () => {
    const { json: doc } = await t.api('POST', '/documents', { html: page('<p>x</p>') })
    const count = t.mock.docs.size
    t.mock.broken.add('descendant')
    assert.equal((await t.publish(doc.id)).json.cloud.state, 'failed')
    t.mock.broken.clear()
    assert.equal((await t.publish(doc.id)).json.cloud.state, 'ready')
    assert.equal(t.mock.docs.size, count + 1)
  })
})

describe('不能转换的情况', () => {
  it('没有登录、有错误、缺文件、自由排版，都在写入之前说明原因', async () => {
    const t = await setup()
    try {
      const attempt = async (html: string) => {
        const { json } = await t.api('POST', '/documents', { html })
        const { status, error } = await t.publish(json.id)
        return [status, error.code]
      }
      assert.deepEqual(await attempt(page('<p>x</p>')), [401, 'FEISHU_LOGIN_REQUIRED'])
      assert.deepEqual(await attempt(page('<canvas></canvas>')), [409, 'HAS_PROBLEMS'])
      assert.deepEqual(await attempt(page('<img src="a.png">')), [409, 'MISSING_FILES'])
      assert.deepEqual(await attempt(page('<p>x</p>', '<title>a</title><meta name="mode" content="free">')), [409, 'FREE_MODE'])
      assert.equal(t.mock.docs.size, 0)
    } finally {
      t.close()
    }
  })
  it('应用缺少权限时，只影响用到它的文档', async () => {
    const t = await setup({ scopes: ['offline_access', 'docx:document', 'drive:drive.metadata:readonly'] })
    try {
      await t.login()
      const { json: plain } = await t.api('POST', '/documents', { html: page('<p>x</p>') })
      assert.equal((await t.publish(plain.id)).json.cloud.state, 'ready')
      const { json: board } = await t.api('POST', '/documents', { html: page('<whiteboard>graph LR</whiteboard>') })
      const { error } = await t.publish(board.id)
      assert.deepEqual([error.code, error.message], ['MISSING_PERMISSION', '飞书应用还没有开通：画板'])
    } finally {
      t.close()
    }
  })
})

describe('表格工具', () => {
  it('列号和字段格式', () => {
    assert.deepEqual([0, 25, 26, 51, 52, 701, 702].map(columnName), ['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA'])
    assert.deepEqual(fieldSpec({ name: 'n', kind: 'number' }, [1200.5, 3]).property, { formatter: '1,000.00' })
    assert.deepEqual(fieldSpec({ name: 'n', kind: 'number' }, [1.25]).property, { formatter: '0.00' })
    assert.deepEqual(fieldSpec({ name: 'd', kind: 'date' }, [Date.parse('2026-12-31T18:00:00+08:00')]).property, { date_formatter: 'yyyy/MM/dd HH:mm' })
  })
})
