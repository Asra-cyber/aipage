import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { CHART_TYPES, type ChartOptions, type ChartType, drawChart } from '../src/format/chart.ts'
import { readData, readNumber } from '../src/format/data.ts'
import { parseCloudDoc } from '../src/format/parse.ts'
import { readSource } from '../src/format/source.ts'
import { plainText } from '../src/format/text.ts'
import { fromMarkdown, toMarkdown } from '../src/format/markdown.ts'
import { page, setup } from './helpers.ts'

const options = (o: Partial<ChartOptions> = {}): ChartOptions => ({ type: 'bar', title: '', unit: '', x: '', y: [], series: '', highlight: '', ...o })
const draw = (csv: string, o: Partial<ChartOptions> = {}) => {
  const problems: string[] = []
  const result = drawChart(readData(csv), options(o), (message) => problems.push(message))
  return { svg: result?.svg ?? '', alt: result?.alt ?? '', problems }
}
const parse = (body: string, data: Record<string, string> = {}, sources = false) => parseCloudDoc(readSource(page(body)), 'Asia/Shanghai', { data: (ref) => data[ref], sources })
const texts = (doc: ReturnType<typeof parse>) => doc.roots.map((id) => plainText(doc.blocks.get(id)!.text))

describe('读数据', () => {
  it('CSV、TSV、带引号和换行的内容、JSON', () => {
    assert.deepEqual(readData('\ufeff名称,说明\r\n甲,"有,逗号"\r\n乙,"两""行\n文字"\r\n'), { columns: ['名称', '说明'], rows: [['甲', '有,逗号'], ['乙', '两"行\n文字']] })
    assert.deepEqual(readData('a\tb\n1\t2'), { columns: ['a', 'b'], rows: [['1', '2']] })
    assert.deepEqual(readData('[{"月份":"一月","收入":120},{"月份":"二月"}]'), { columns: ['月份', '收入'], rows: [['一月', '120'], ['二月', '']] })
    for (const [text, message] of [['', /空的/], ['只有,列名', /第一行应该是列名/], ['[1,2]', /对象的数组/], ['{"a":', /JSON 格式/]] as const) assert.throws(() => readData(text), message)
    assert.deepEqual([readNumber('1,200.5'), readNumber('38%'), readNumber('¥42'), readNumber('-3'), readNumber('约 5')], [{ value: 1200.5, percent: false }, { value: 38, percent: true }, { value: 42, percent: false }, { value: -3, percent: false }, null])
  })
})

describe('图表', () => {
  const csv = '月份,收入,成本\n一月,120,80\n二月,135,86\n三月,,90'

  it('柱子的高度和数值成比例，从 0 开始', () => {
    const { svg, alt, problems } = draw('项,值\n甲,50\n乙,100')
    const heights = [...svg.matchAll(/<path d="M[\d.]+ ([\d.]+)V([\d.]+)Q/g)].map((m) => Number(m[1]) - Number(m[2]) + 3)
    assert.equal(heights.length, 2)
    assert.ok(Math.abs(heights[1]! / heights[0]! - 2) < 0.02, String(heights))
    assert.deepEqual([alt, problems], ['柱状图。甲 50，乙 100', []])
  })

  it('五种图都能画，多系列有图例，缺的数留空，颜色跟随配色', () => {
    for (const type of Object.keys(CHART_TYPES) as ChartType[]) {
      const { svg, problems } = draw(csv, { type, y: type === 'pie' ? ['成本'] : [], title: '标题', unit: '万元' })
      assert.match(svg, /^<svg [^>]*viewBox="0 0 820 \d+"/, type)
      assert.doesNotMatch(svg, /NaN|undefined|Infinity|#[0-9a-f]{3,6}"/i, type)
      assert.match(svg, /标题[\s\S]*单位：万元/)
      assert.deepEqual(problems, [], type)
      if (type !== 'pie') assert.match(svg, />收入<[\s\S]*>成本</)
    }
  })

  it('长表按系列分开；负数、全是 0、只有一条数据也能画', () => {
    assert.match(draw('月,区,数\n一,东,1\n一,西,2\n二,东,3', { x: '月', y: ['数'], series: '区' }).alt, /东：一 1，二 3；西：一 2，二 无/)
    for (const type of ['bar', 'hbar', 'line', 'stacked'] as const) {
      for (const data of ['a,b\n甲,-3\n乙,5', 'a,b\n甲,0\n乙,0', 'a,b\n甲,7', 'a,b\n甲,-1\n乙,-2']) assert.doesNotMatch(draw(data, { type }).svg, /NaN|Infinity|undefined/, `${type} ${data}`)
    }
  })

  it('列名写错、系列太多、没有数字，都说明怎么改', () => {
    assert.match(draw(csv, { y: ['利润'] }).problems[0]!, /没有列「利润」/)
    assert.match(draw('a,b\n甲,乙').problems[0]!, /没有可以画的数字列/)
    assert.match(draw(`x,${'abcdefg'.split('').join(',')}\n1,1,1,1,1,1,1,1`).problems[0]!, /7 个系列/)
    assert.match(draw('项,值\n甲,很多\n乙,3', { y: ['值'] }).problems[0]!, /不是数字的内容/)
    assert.match(draw(Array.from({ length: 9 }, (_, i) => `渠道${i},${i + 1}`).reduce((a, b) => `${a}\n${b}`, '渠道,数'), { type: 'pie' }).svg, /其他 4 项/)
  })

  it('标签里直接写数据或引用文件，转换时是图片；出错时有行号', () => {
    const inline = parse('\n<chart type="bar" title="收入">\n月份,收入\n一月,3\n</chart>')
    const block = inline.blocks.get(inline.roots[0]!)!
    assert.deepEqual([block.block_type, block.local.alt, inline.problems], [27, '柱状图：收入。一月 3', []])
    const file = parse('<chart data="./a.csv" y="收入"/>\n<p>后面的内容还在</p>', { './a.csv': csv })
    assert.equal(file.blocks.get(file.roots[0]!)!.local.data, './a.csv')
    assert.equal(texts(file)[1], '后面的内容还在')
    assert.deepEqual(parse('\n<chart type="radar">a,b\n1,2</chart>\n<chart data="https://x.com/a.csv"></chart>').problems.map((p) => [p.level, p.lines]), [['error', [2]], ['error', [4]]])
    // 文件还没上传时先占位，不算错误
    assert.deepEqual(parse('<chart data="./没有.csv"></chart>').problems, [])
  })

  it('表格引用数据文件：普通表格、电子表格、多维表格，可以选列', () => {
    const data = { './a.csv': '月份,收入,备注\n一月,120,<b>注意</b>\n二月,135,' }
    const doc = parse('<table data="./a.csv"></table><table type="sheet" data="./a.csv" columns="月份,收入"></table><table type="base" data="./a.csv"><tr><th>月份</th><th type="number">收入</th></tr></table>', data)
    const [table, sheet, base] = doc.roots.map((id) => doc.blocks.get(id)!)
    assert.deepEqual([table!.table!.property.row_size, table!.table!.property.column_size, table!.table!.property.header_row], [3, 3, true])
    assert.equal(plainText(doc.blocks.get(doc.blocks.get(table!.children[5]!)!.children[0]!)!.text), '<b>注意</b>')
    assert.deepEqual(sheet!.local.sheet!.rows.map((r) => r.map((c) => c.value)), [['月份', '收入'], ['一月', 120], ['二月', 135]])
    assert.deepEqual([base!.local.base!.fields.map((f) => f.kind), base!.local.base!.records], [['text', 'number'], [['一月', 120], ['二月', 135]]])
    assert.match(parse('<table data="./a.csv" columns="利润"></table>', data).problems[0]!.message, /没有列「利润」/)
  })

  it('Markdown 编辑时原样保留', () => {
    const html = page('<p>前</p>\n<chart type="line" data="./a.csv" y="收入" title="标题"></chart>\n<table type="sheet" data="./a.csv"></table>\n<p>数字 <span source="年报">12%</span></p>')
    const md = toMarkdown(html)
    const back = fromMarkdown(html, { ...md, markdown: md.markdown.replace('前', '改过') }).html
    assert.match(back, /改过[\s\S]*<chart type="line" data="\.\/a\.csv" y="收入" title="标题"><\/chart>[\s\S]*<table type="sheet" data="\.\/a\.csv"><\/table>[\s\S]*<span source="年报">12%<\/span>/)
  })
})

describe('数字的来源', () => {
  it('正文标序号，文末列出来源；相同来源只列一次；待确认会标出来', () => {
    const doc = parse('<p>增长 <span source="2026 年报">12%</span>，成本 <b source="2026 年报">3 万元</b>，份额 <span source="待确认">18%</span>，用户 <span source="看板 https://example.com/a">5 亿</span></p><chart source="财务系统">a,b\n甲,1</chart>')
    assert.deepEqual(texts(doc), ['增长 12%[1]，成本 3 万元[1]，份额 18%（待确认），用户 5 亿[2]', '', '来源：财务系统', '数据来源', '2026 年报', '看板'])
    assert.equal(doc.blocks.get(doc.roots.at(-1)!)!.text!.elements[0]!.text_run!.text_element_style!.link!.url, 'https://example.com/a')
    assert.deepEqual(doc.problems, [])
  })

  it('用过来源或加了 --sources，才列出没标的数字；年份、编号和代码不算', () => {
    const body = '\n<p>2026 年第 3 季度增长 12%，收入 1,200 万元，共 3 个步骤，版本 1.4.0</p>\n<pre><code>rate = 50%</code></pre>\n<table><tr><td>120</td></tr></table>'
    assert.deepEqual(parse(body).problems, [])
    assert.deepEqual(parse(body, {}, true).problems.map((p) => [p.message, p.lines]), [['有 3 处数字没有标来源：12%、1,200 万元、表格', [2, 4]]])
    assert.match(parse(`${body}<p><span source="年报">5%</span></p>`).problems[0]!.message, /^有 3 处数字没有标来源/)
  })
})

describe('数据变了', () => {
  let t: Awaited<ReturnType<typeof setup>>
  before(async () => {
    t = await setup()
    await t.login()
  })
  after(() => t.close())

  it('只改数据文件再提交，网页和飞书都更新，飞书里只动用到它的那几块', async () => {
    const write = (name: string, text: string) => writeFileSync(join(t.home, name), text)
    write('a.csv', '月份,收入\n一月,120\n二月,135')
    write('b.csv', '项,值\n甲,1')
    write('a.html', page('<p>说明文字</p>\n<chart data="./a.csv"></chart>\n<table data="./a.csv"></table>\n<chart data="./b.csv"></chart>'))
    const checked = await t.cli(['check', 'a.html'])
    assert.deepEqual([checked.code, checked.json.files], [0, ['./a.csv', './b.csv']])
    const done = await t.cli(['publish', 'a.html'])
    assert.equal(done.code, 0, done.stderr)
    const cloud = done.json.cloud.url.split('/').pop()
    const images = () => t.mock.outline(cloud).filter((b) => b.block_type === 27).map((b) => b.image.token)
    const [first, second] = images()
    write('a.csv', '月份,收入\n一月,120\n二月,150\n三月,170')
    const again = await t.cli(['publish', 'a.html'])
    assert.deepEqual([again.code, again.json.plan.conflicts], [0, []], again.stderr)
    const now = images()
    assert.notEqual(now[0], first)
    assert.equal(now[1], second)
    const table = t.mock.outline(cloud).find((b) => b.block_type === 31)!
    assert.equal(table.table.property.row_size, 4)
    assert.match(await (await t.request(`/d/${done.json.id}/`)).text(), /三月/)
    // 数据写坏了也能说明原因
    write('a.csv', '月份,收入')
    const bad = await t.cli(['check', 'a.html'])
    assert.deepEqual([bad.code, bad.json.problems[0].lines], [4, [2, 3]])
  })

  it('没有数据文件时，检查和转换都会指出来', async () => {
    writeFileSync(join(t.home, 'c.html'), page('<chart data="./没有.csv"></chart>'))
    assert.match((await t.cli(['check', 'c.html'])).json.problems[0].message, /找不到文件：\.\/没有\.csv/)
    assert.equal((await t.cli(['publish', 'c.html'])).error.code, 'HAS_PROBLEMS')
  })
})
