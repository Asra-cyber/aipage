import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { evaluateSheet } from '../src/format/formula.ts'
import { parseCloudDoc, widthRatios } from '../src/format/parse.ts'
import { renderCloudDoc } from '../src/format/render.ts'
import { readSource } from '../src/format/source.ts'
import { parseTime } from '../src/format/text.ts'
import type { Block } from '../src/format/types.ts'
import { page } from './helpers.ts'

const TZ = 'Asia/Shanghai'
const parse = (body: string, head?: string) => {
  const doc = parseCloudDoc(readSource(page(body, head)), TZ)
  const roots = doc.roots.map((id) => doc.blocks.get(id)!)
  const kids = (b: Block) => b.children.map((id) => doc.blocks.get(id)!)
  const html = renderCloudDoc(doc, { timeZone: TZ, asset: (ref) => (ref.includes('missing') ? undefined : { url: `/files/${ref}`, size: 2048, width: 400, height: 200 }) }).html
  return { ...doc, roots, first: roots[0]!, kids, html, messages: doc.problems.map((p) => `${p.level}:${p.message}`) }
}
const text = (b: Block) => b.text!.elements.map((e) => e.text_run?.content ?? '').join('')
const types = (blocks: Block[]) => blocks.map((b) => b.block_type)

describe('标题', () => {
  it('取自 <title>，正文开头重复的 h1 去掉', () => {
    const d = parse('<h1>测试</h1><h1>背景</h1>')
    assert.equal(d.title, '测试')
    assert.deepEqual(d.roots.map(text), ['背景'])
  })
  it('没有 <title> 时用第一个 h1；都没有时报错', () => {
    assert.equal(parse('<h1>来自正文</h1><p>x</p>', '').title, '来自正文')
    assert.match(parse('<p>x</p>', '').messages[0]!, /error:缺少标题/)
  })
  it('一到九级标题', () => {
    const d = parse([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<h${n}>标题${n}</h${n}>`).join(''))
    assert.deepEqual(types(d.roots), [3, 4, 5, 6, 7, 8, 9, 10, 11])
    assert.deepEqual(d.problems, [])
  })
})

describe('标题编号', () => {
  const titles = (body: string, head?: string) => {
    const d = parse(body, head)
    return { all: d.roots.filter((b) => b.block_type <= 11 && b.block_type >= 3).map(text), problems: d.problems.map((p) => p.message) }
  }
  const AUTO = '<title>页</title><meta name="numbering" content="auto">'

  it('按层级编成 1、1.1、1.1.1，最高一级从 1 开始', () => {
    assert.deepEqual(titles('<h2>甲</h2><h3>乙</h3><h3>丙</h3><h4>丁</h4><h2>戊</h2><h3>己</h3>', AUTO).all, ['1 甲', '1.1 乙', '1.2 丙', '1.2.1 丁', '2 戊', '2.1 己'])
    // 跳过了一级也不会出错
    assert.deepEqual(titles('<h1>甲</h1><h3>乙</h3><h2><strong>丙</strong></h2>', AUTO).all, ['1 甲', '1.1.1 乙', '1.2 丙'])
  })

  it('只给写了 seq 的标题编号，可以指定从几开始；重复编号会提醒', () => {
    assert.deepEqual(titles('<h1>前言</h1><h1 seq="auto">甲</h1><h1 seq="5">乙</h1><h1 seq="auto">丙</h1>').all, ['前言', '1 甲', '5 乙', '6 丙'])
    assert.match(titles('<h1>1. 背景</h1><h1>2026 年计划</h1>', AUTO).problems.join(), /文字里又写了一遍编号/)
    assert.deepEqual(titles('<h1>2026 年计划</h1>', AUTO).problems, [])
  })
})

describe('文字', () => {
  it('样式、颜色和链接', () => {
    const { first } = parse('<p><b>粗</b><i>斜</i><u>线</u><del>删</del><code>码</code><span text-color="red" background-color="light-blue">色</span><a href="https://a.com/?x=1&amp;y=2">链</a></p>')
    assert.deepEqual(first.text!.elements.map((e) => e.text_run!.text_element_style), [
      { bold: true }, { italic: true }, { underline: true }, { strikethrough: true }, { inline_code: true },
      { text_color: 1, background_color: 5 }, { link: { url: 'https://a.com/?x=1&y=2' } },
    ])
  })
  it('空白的处理和浏览器一致，中文之间的换行不变成空格', () => {
    assert.equal(text(parse('<p>\n  第一行\n  第二行 <b>粗</b> 后<br>  新行  </p>').first), '第一行第二行 粗 后\n新行')
    assert.equal(text(parse('<p>hello\nworld</p>').first), 'hello world')
  })
  it('公式里没有转义的 < 也能完整保留', () => {
    const { first, html } = parse('<p><latex>a < b \\le c</latex></p>')
    assert.equal(first.text!.elements[0]!.equation!.content, 'a < b \\le c')
    assert.match(html, /katex-display/)
  })
  it('@人、@文档和日期', () => {
    const { first, html, messages } = parse('<p><cite type="user" user-id="ou_1">张三</cite><cite type="user">李四</cite><cite type="doc" href="https://x.feishu.cn/wiki/AbCdEfGhIjKl">说明</cite><time datetime="2026-12-31 18:00"></time></p>')
    const [user, plain, doc, time] = first.text!.elements
    assert.deepEqual(user!.mention_user, { user_id: 'ou_1', name: '张三' })
    assert.equal(plain!.text_run!.content, '@李四')
    assert.deepEqual([doc!.mention_doc!.token, doc!.mention_doc!.obj_type], ['AbCdEfGhIjKl', 16])
    assert.equal(time!.reminder!.expire_time, Date.parse('2026-12-31T18:00:00+08:00'))
    assert.ok(html.includes('@张三') && html.includes('2026年12月31日 18:00'))
    assert.equal(messages.length, 1)
  })
  it('危险的链接被去掉，内容被转义', () => {
    const { html, messages } = parse('<p><a href="javascript:alert(1)">点</a>&lt;script&gt;</p><p onclick="x()">y</p>')
    assert.ok(!html.includes('javascript:') && !html.includes('onclick') && html.includes('&lt;script&gt;'))
    assert.match(messages[0]!, /链接地址无效/)
  })
  it('时间没有写时区时按配置的时区', () => {
    assert.equal(parseTime('2026-07-01', 'America/New_York').ms, Date.parse('2026-07-01T00:00:00-04:00'))
    assert.equal(parseTime('2026-01-01T08:00:00Z', TZ).ms, Date.parse('2026-01-01T08:00:00Z'))
    assert.ok(Number.isNaN(parseTime('2026-02-30', TZ).ms))
  })
})

describe('列表和容器', () => {
  it('嵌套列表、起始编号、待办的两种写法', () => {
    const d = parse('<ul><li>一<ul><li>子</li></ul></li></ul><ol start="3"><li>三</li><li>四</li></ol><ul><li><input type="checkbox" checked> 做完</li></ul><checkbox>没做</checkbox>')
    assert.deepEqual(types(d.roots), [12, 13, 13, 17, 17])
    assert.equal(text(d.kids(d.first)[0]!), '子')
    assert.deepEqual(d.roots.slice(1).map((b) => b.text!.style), [{ sequence: '3' }, { sequence: 'auto' }, { done: true }, { done: false }])
    assert.ok(d.html.includes('<li value="4">'))
    assert.deepEqual(d.problems, [])
  })
  it('子列表直接写在 ul 里也能识别', () => {
    const d = parse('<ul><li>一</li><ul><li>子</li></ul></ul>')
    assert.equal(d.roots.length, 1)
    assert.equal(text(d.kids(d.first)[0]!), '子')
  })
  it('列表项里的多个段落，第一段是列表项本身', () => {
    const d = parse('<ul><li><p>第一段</p><p>第二段</p></li></ul>')
    assert.deepEqual([text(d.first), text(d.kids(d.first)[0]!)], ['第一段', '第二段'])
  })
  it('高亮块、引用、折叠和分栏', () => {
    const d = parse('<callout emoji="💡" background-color="light-red" border-color="red"><p>x</p></callout><blockquote>引</blockquote><details><summary><h2>收起</h2></summary><p>里</p></details><grid><column width-ratio="0.3">左</column><column width-ratio="0.7">右</column></grid>')
    assert.deepEqual(types(d.roots), [19, 34, 4, 24])
    assert.deepEqual(d.first.callout, { emoji_id: 'bulb', background_color: 1, border_color: 1 })
    assert.equal(d.roots[2]!.text!.style!.folded, true)
    assert.deepEqual(d.kids(d.roots[3]!).map((c) => c.grid_column!.width_ratio), [30, 70])
    assert.deepEqual(d.problems, [])
  })
  it('空的容器补一个空段落', () => {
    const d = parse('<callout></callout>')
    assert.equal(d.kids(d.first).length, 1)
  })
  it('列宽比例合计 100', () => {
    assert.deepEqual(widthRatios([1, 1, 1]), [34, 33, 33])
    assert.deepEqual(widthRatios([Number.NaN, 40]), [50, 50])
  })
})

describe('表格', () => {
  it('合并单元格展开成完整的矩阵', () => {
    const d = parse('<table><tr><th>A</th><th>B</th></tr><tr><td rowspan="2">x</td><td>1</td></tr><tr><td>2</td></tr></table>')
    assert.deepEqual(d.first.table!.property, { row_size: 3, column_size: 2, column_width: [410, 410], header_row: true, header_column: false })
    assert.equal(d.first.children.length, 6)
    assert.deepEqual(d.first.local.merges, [{ row: 1, col: 0, rows: 2, cols: 1 }])
    assert.ok(d.html.includes('rowspan="2"'))
  })
  it('列宽来自 col，没写的平分剩余宽度', () => {
    assert.deepEqual(parse('<table><colgroup><col width="120"><col></colgroup><tr><td>1</td><td>2</td></tr></table>').first.table!.property.column_width, [120, 700])
  })
  it('电子表格识别数字、公式和链接，并在网页里算出结果', () => {
    const d = parse('<table type="sheet"><tr><th>项</th><th>值</th></tr><tr><td>001</td><td>1,200</td></tr><tr><td><a href="https://a.com">链</a></td><td>=SUM(B2:B2)*2</td></tr></table>')
    assert.deepEqual(d.first.local.sheet!.rows.map((r) => r.map((c) => c.value)), [['项', '值'], ['001', 1200], [{ type: 'url', text: '链', link: 'https://a.com' }, { type: 'formula', text: '=SUM(B2:B2)*2' }]])
    assert.match(d.html, /title="=SUM\(B2:B2\)\*2" class="num">2400</)
  })
  it('多维表格按字段类型解析', () => {
    const d = parse('<table type="base"><tr><th>名</th><th type="select">态</th><th type="multi-select">签</th><th type="date">日</th><th type="progress">进</th><th type="checkbox">完</th><th type="currency">钱</th><th type="rating">级</th></tr><tr><td>甲</td><td>做</td><td>a,b</td><td>2026-12-31</td><td>60%</td><td>是</td><td>$1,200.5</td><td>4</td></tr></table>')
    assert.deepEqual(d.first.local.base!.records, [['甲', '做', ['a', 'b'], Date.parse('2026-12-31T00:00:00+08:00'), 0.6, true, 1200.5, 4]])
    assert.equal(d.first.local.base!.fields[6]!.currency, 'USD')
    assert.deepEqual(d.problems, [])
  })
  it('多维表格里识别不了的值会指出是哪一列', () => {
    assert.match(parse('<table type="base"><tr><th>名</th><th type="date">日</th></tr><tr><td>甲</td><td>下周</td></tr></table>').messages[0]!, /「日」列有无法识别的值/)
  })
  it('循环引用和不支持的函数不显示结果', () => {
    const cell = (t: string) => ({ text: t, value: t.startsWith('=') ? { type: 'formula' as const, text: t } : Number(t) })
    const rows = [['=B1', '=A1', '2'], ['=VLOOKUP(C1)', '=ROUND(C1/3,2)', '=(C1+1)^2']].map((r) => r.map(cell))
    assert.deepEqual(evaluateSheet({ rows, headerRows: 0, merges: [], widths: [] }), [[null, null, null], [null, '0.67', '9']])
  })
})

describe('代码、图和媒体', () => {
  it('代码块的语言、转义，以及没有转义的代码', () => {
    const d = parse('<pre lang="py"><code>if a &lt; b:\n  pass\n</code></pre><pre><code class="language-html"><div>x</div></code></pre>')
    assert.deepEqual(d.roots.map(text), ['if a < b:\n  pass', '<div>x</div>'])
    assert.deepEqual(d.roots.map((b) => b.text!.style!.language), [49, 24])
    assert.match(d.messages[0]!, /没转义的标签/)
  })
  it('Mermaid 里的箭头和换行标签保持原样', () => {
    const d = parse('<whiteboard type="mermaid">graph TD\nA-->B[x<br/>y]</whiteboard><pre class="mermaid">graph LR</pre><whiteboard>@startuml\n@enduml</whiteboard>')
    assert.deepEqual(d.roots.map((b) => b.local.diagram), [
      { syntax: 'mermaid', code: 'graph TD\nA-->B[x<br/>y]' }, { syntax: 'mermaid', code: 'graph LR' }, { syntax: 'plantuml', code: '@startuml\n@enduml' },
    ])
  })
  it('图片、说明文字和 SVG', () => {
    const d = parse('<figure><img src="./a.png" width="300"><figcaption>说明</figcaption></figure><svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>')
    assert.deepEqual([d.first.local.src, d.first.local.width, d.first.image!.caption], ['./a.png', 300, { content: '说明' }])
    assert.match(d.roots[1]!.local.svg!, /^<svg xmlns="http/)
    assert.ok(d.html.includes('width:300px') && d.html.includes('data:image/svg+xml;base64,'))
  })
  it('自闭合的附件标签不会吞掉后面的内容', () => {
    const d = parse('<file src="./r.pdf" view="preview"/><p>后面</p>')
    assert.deepEqual(types(d.roots), [23, 2])
    assert.deepEqual(d.first.file, { name: 'r.pdf', view_type: 2 })
  })
  it('能内嵌的网站用 iframe，其他改成链接', () => {
    const d = parse('<iframe src="https://www.bilibili.com/video/BV1xx"></iframe><iframe src="https://example.com/x"></iframe>')
    assert.deepEqual([d.first.iframe!.component.type, d.roots[1]!.block_type], [1, 2])
    assert.ok(d.html.includes('player.bilibili.com'))
  })
})

describe('飞书官方工具的写法', () => {
  it('官方标签和属性可以直接用', () => {
    const d = parse('<p align="center">居中</p><pre lang="go" caption="示例"><code>fmt.Println(&quot;hi&quot;)</code></pre><img path="@./photo.png"/><img href="https://a.com/x.png"/><figure view-type="Preview"><source path="@./r.pdf" name="报告.pdf"/></figure><ol><li seq="3">三</li><li seq="auto">四</li></ol><p><cite type="doc" doc-id="AbCdEfGhIjKl"/><time expire-time="1775916000000" should-notify="false">提醒</time></p><chat_card chat-id="oc_1"/><p>尾</p>')
    assert.deepEqual(d.problems, [])
    assert.deepEqual(types(d.roots), [2, 2, 14, 27, 27, 23, 13, 13, 2, 20, 2])
    assert.deepEqual([d.roots[3]!.local.src, d.roots[4]!.local.src, d.roots[5]!.local.src], ['./photo.png', 'https://a.com/x.png', './r.pdf'])
    assert.deepEqual(d.roots[5]!.file, { name: '报告.pdf', view_type: 2 })
    assert.deepEqual(d.roots.slice(6, 8).map((b) => b.text!.style!.sequence), ['3', 'auto'])
    assert.equal(d.roots[8]!.text!.elements[1]!.reminder!.expire_time, 1775916000000)
  })
  it('接口做不到的给出代替写法，能保留的内容都保留', () => {
    const d = parse('<h1 seq="auto">标题</h1><bookmark name="站点" href="https://a.com"></bookmark><button action="OpenLink" src="https://b.com">打开</button><table><caption>表名</caption><tr><td vertical-align="middle" background-color="light-red">1</td></tr></table><sheet type="blank"/><task task-id="x"/><p>他说<q>好</q></p>')
    assert.deepEqual(d.roots.filter((b) => b.text).map(text), ['1 标题', '站点', '打开', '表名', '他说“好”'])
    assert.deepEqual(d.problems.filter((p) => p.level === 'error').map((p) => p.hint), ['新表格写成 <table type="sheet">，数据直接写在里面', '用 <checkbox> 或多维表格代替'])
    assert.equal(d.problems.filter((p) => p.level === 'warning').length, 4)
  })
  it('嵌套规则和真实接口的测试结果一致', () => {
    const body: Record<string, string> = { 代码: '<pre><code>x</code></pre>', 图片: '<img src="a.png">', 附件: '<file src="a.txt"></file>', 表格: '<table><tr><td>1</td></tr></table>', 电子表格: '<table type="sheet"><tr><td>1</td></tr></table>', 多维表格: '<table type="base"><tr><th>a</th></tr></table>', 高亮块: '<callout><p>x</p></callout>', 引用: '<blockquote><p>x</p></blockquote>', 分栏: '<grid><column>1</column><column>2</column></grid>', 画板: '<whiteboard>graph LR</whiteboard>', 分割线: '<hr>' }
    const within: Record<string, (s: string) => string> = { 高亮块: (s) => `<callout>${s}</callout>`, 引用: (s) => `<blockquote>${s}</blockquote>`, 单元格: (s) => `<table><tr><td>${s}</td></tr></table>`, 分栏: (s) => `<grid><column>${s}</column><column>x</column></grid>`, 列表: (s) => `<ul><li>x${s}</li></ul>` }
    const refused = Object.fromEntries(Object.entries(within).map(([name, wrap]) => [name, Object.keys(body).filter((k) => parse(wrap(body[k]!)).problems.some((p) => p.level === 'error'))]))
    assert.deepEqual(refused, {
      高亮块: ['代码', '图片', '附件', '表格', '电子表格', '多维表格', '高亮块', '分栏', '画板', '分割线'],
      引用: ['表格', '电子表格', '多维表格', '高亮块', '引用', '画板'], 单元格: ['表格', '电子表格', '多维表格'], 分栏: ['多维表格', '分栏'], 列表: [],
    })
  })
})

describe('检查', () => {
  it('不符合嵌套规则的内容给出行号和改法', () => {
    const d = parse('<p>x</p>\n<callout>\n<img src="a.png"></callout>\n<grid><column><grid><column>1</column><column>2</column></grid></column><column>b</column></grid>\n<table><tr><td><table><tr><td>1</td></tr></table></td></tr></table>')
    assert.deepEqual(d.problems.map((p) => [p.message, p.lines[0]]), [['高亮块里不能放图片', 3], ['分栏里不能放分栏', 4], ['单元格里不能放表格', 5]])
    assert.ok(d.problems.every((p) => p.level === 'error' && p.hint))
  })
  it('不支持的标签报错，样式和脚本只是提醒', () => {
    const d = parse('<style>p{}</style><script>x</script><div class="card"><p>x</p></div><canvas></canvas>')
    assert.deepEqual(d.problems.map((p) => p.level), ['error', 'warning', 'warning', 'warning'])
    assert.equal(d.roots.length, 1)
  })
  it('相同的问题合并成一条', () => {
    assert.deepEqual(parse('<p>a<sup>1</sup></p>\n<p>b<sup>2</sup></p>').problems.map((p) => p.lines), [[1, 2]])
  })
  it('超过单次写入上限的表格在检查时就指出', () => {
    const d = parse(`<table>${'<tr><td>1</td><td>2</td></tr>'.repeat(300)}</table>`)
    assert.match(d.messages[0]!, /error:表格内容太多/)
  })
  it('分栏必须一次写完，画板超过单次上限时在检查时就指出', () => {
    const grid = (n: number) => parse(`<grid><column>${'<whiteboard>graph LR</whiteboard>'.repeat(n)}</column><column><p>右</p></column></grid>`).messages
    assert.deepEqual(grid(5), [])
    assert.match(grid(6)[0]!, /error:一个分栏里最多 5 个画板/)
  })
  it('跳转目标不存在时提醒', () => {
    assert.match(parse('<h1 id="a">甲</h1><p><a href="#b">跳</a></p>').messages[0]!, /没有 id 为「b」的标题/)
  })
})
