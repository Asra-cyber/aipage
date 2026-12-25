import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { Node } from 'prosemirror-model'
// @ts-expect-error 浏览器用的脚本，没有类型
import { schema } from '../public/editor-schema.js'
import { applyEditable, type EditNode, resizeSvg, toEditable } from '../src/format/editable.ts'
import { parseCloudDoc } from '../src/format/parse.ts'
import { renderCloudDoc } from '../src/format/render.ts'
import { readSource } from '../src/format/source.ts'
import { CONTENT_DIR } from '../src/free/presets.ts'
import { page } from './helpers.ts'

const ZONE = 'Asia/Shanghai'
const DATA: Record<string, string> = { './a.csv': '月份,收入\n一月,120\n二月,135' }
const parse = (html: string, editing = false) => parseCloudDoc(readSource(html), ZONE, { data: (ref) => DATA[ref], editing })
/** 打开编辑器：经过编辑器自己的格式检查，得到它会提交回来的内容 */
const open = (html: string) => {
  const node = Node.fromJSON(schema, toEditable(parse(html, true), { timeZone: ZONE, palette: '', asset: () => undefined }))
  node.check()
  const [title, ...content] = node.toJSON().content as EditNode[]
  return { title: title!.content?.[0]?.text ?? '', content }
}
const save = (html: string, edit: (content: EditNode[]) => EditNode[] = (c) => c, title?: string) => {
  const doc = open(html)
  return applyEditable(html, title ?? doc.title, edit(doc.content), ZONE)
}
/** 强制重新生成全部内容，不用原来的源码 */
const rewrite = (html: string) => {
  const doc = open(html)
  return applyEditable(page('', html.match(/<head>([\s\S]*?)<\/head>/)![1]), doc.title, doc.content, ZONE)
}
const bodyOf = (html: string) => html.match(/<body>\s*([\s\S]*?)\s*<\/body>/)![1]!
/** 网页上看到的样子。没有写 id 的标题用的是自动编号，不参与比较 */
const seen = (html: string) => {
  const doc = parse(html)
  const { cover, html: body } = renderCloudDoc(doc, { timeZone: ZONE, asset: () => undefined })
  return { title: doc.title, cover, body: body.replace(/ id="b\d+"/g, ''), errors: doc.problems.filter((p) => p.level === 'error').map((p) => p.message) }
}
const text = (value: string) => ({ type: 'paragraph', content: [{ type: 'text', text: value }] })

describe('在网页上编辑飞书文档', () => {
  const files = [...readdirSync(join(CONTENT_DIR, 'templates/feishu')).map((f) => join(CONTENT_DIR, 'templates/feishu', f)), join(CONTENT_DIR, 'samples/intro.html')]

  it('打开后没有改动时，源码一个字都不变', () => {
    for (const file of files) {
      const html = readFileSync(file, 'utf8')
      assert.equal(save(html), html, file)
    }
  })

  it('所有内容都重新生成时，看到的样子也不变', () => {
    for (const file of files) {
      const html = readFileSync(file, 'utf8')
      assert.deepEqual(seen(rewrite(html)), seen(html), file)
    }
  })

  it('只有改过的段落会变，其他段落、注释和 <head> 保持原来的写法', () => {
    const html = '<!DOCTYPE html>\n<html>\n<head>\n<meta name="palette" content="bronze">\n<title>旧</title>\n</head>\n<body>\n<!-- 第一节 -->\n<h1   id="a">一</h1>\n\n<p>改这里</p>\n<ul><li>原样</li>\n</ul>\n</body>\n</html>\n'
    assert.equal(save(html, ([a, , c]) => [a!, text('改过 <b>'), c!], 'A & B'), html.replace('改这里', '改过 &lt;b&gt;').replace('\n\n<p>', '\n<p>').replace('旧', 'A &amp; B'))
    // 移动段落也不重写
    assert.equal(bodyOf(save(html, ([a, b, c]) => [c!, a!, b!])), '<ul><li>原样</li>\n</ul>\n<!-- 第一节 -->\n<h1   id="a">一</h1>\n\n<p>改这里</p>')
  })

  it('改标题：清空后用默认标题；开头和标题重复的 <h1> 不会冒出来', () => {
    assert.match(save(page('<p>x</p>'), undefined, ' '), /<title>未命名文档<\/title>/)
    assert.equal(open(page('<p>x</p>', '<title>未命名文档</title>')).title, '')
    const html = page('<h1>周报</h1><p>x</p>', '<title>周报</title>')
    assert.equal(save(html), html)
    assert.deepEqual(seen(save(html, undefined, '月报')), seen(page('<p>x</p>', '<title>月报</title>')))
    assert.deepEqual(seen(save('<title>旧</title><p>旧</p>', () => [text('新')], '新')), seen(page('<p>新</p>', '<title>新</title>')))
  })

  it('连续的空格、换行和代码开头的空行都能留住', () => {
    const one = (node: EditNode) => bodyOf(save(page('<p>x</p>'), () => [node]))
    assert.equal(one(text(' a  b   c ')), '<p>&nbsp;a &nbsp;b &nbsp;&nbsp;c </p>')
    assert.equal(one({ type: 'paragraph', content: [{ type: 'text', text: 'a' }, { type: 'hard_break' }, { type: 'text', text: 'b' }] }), '<p>a<br>b</p>')
    const code = one({ type: 'code_block', attrs: { lang: 'JavaScript' }, content: [{ type: 'text', text: '\n  <b>' }] })
    assert.equal(code, '<pre lang="javascript"><code>\n\n  &lt;b&gt;</code></pre>')
    assert.deepEqual(open(page(code)).content[0]!.content, [{ type: 'text', text: '\n  <b>' }])
  })

  it('样式相同的相邻文字共用标签', () => {
    const bold = { type: 'strong' }
    const red = { type: 'color', attrs: { c: 1 } }
    const html = save(page('<p>x</p>'), () => [{ type: 'paragraph', content: [{ type: 'text', text: 'a', marks: [red] }, { type: 'text', text: 'b', marks: [bold, red] }, { type: 'text', text: 'c', marks: [bold] }] }])
    assert.equal(bodyOf(html), '<p><span text-color="red">a<strong>b</strong></span><strong>c</strong></p>')
  })

  it('改 SVG 的宽度时按比例缩放', () => {
    assert.equal(resizeSvg('<svg width="100" height="50"><rect/></svg>', 200), '<svg viewBox="0 0 100 50" width="200" height="100"><rect/></svg>')
    assert.equal(resizeSvg('<svg width="100" viewBox="0 0 10 10"/>', 100), '<svg width="100" viewBox="0 0 10 10"/>')
  })

  it('复制标题后，跳转用的 id 只留一个', () => {
    const html = save(page('<h1 id="a">一</h1>'), ([h]) => [h!, structuredClone(h!)])
    assert.equal(bodyOf(html), '<h1 id="a">一</h1>\n<h1>一</h1>')
  })

  it('图表和引用数据的表格是一个整体；改别处时原样保留，来源、编号不会写进源码', () => {
    const body = `<h1 seq="auto">结论</h1>
<p>收入 <span source="2026 年报">905 万元</span>，份额 <b source="待确认">18%</b>。</p>
<chart type="bar" data="./a.csv" title="月收入" source="财务系统"></chart>
<table type="sheet" data="./a.csv"></table>
<chart type="pie">渠道,数
甲,3
乙,5</chart>
<p>结尾</p>`
    const html = page(body, '<title>测试</title><meta name="numbering" content="auto">')
    const { content } = open(html)
    assert.deepEqual(content.map((n) => n.type), ['heading', 'paragraph', 'embed', 'embed', 'embed', 'paragraph'])
    assert.equal(content[0]!.content![0]!.text, '结论')
    assert.match(String(content[2]!.attrs!.view), /<img[^>]*柱状图：月收入[\s\S]*来源：/)
    assert.match(String(content[3]!.attrs!.view), /<td>一月<\/td>/)
    assert.equal(save(html), html)
    assert.equal(bodyOf(save(html, (c) => [...c.slice(0, -1), text('改过的结尾')])), bodyOf(html).replace('<p>结尾</p>', '<p>改过的结尾</p>'))
    // 改了标题和带来源的段落，编号方式和来源都还在
    const edited = save(html, (c) => {
      c[0]!.content![0]!.text = '新的结论'
      c[1]!.content![0]!.text = '上半年收入 '
      return c
    })
    assert.match(edited, /<h1 seq="auto">新的结论<\/h1>/)
    assert.match(edited, /<p>上半年收入 <span source="2026 年报">905 万元<\/span>，份额 <span source="待确认"><strong>18%<\/strong><\/span>。<\/p>/)
    assert.match(seen(edited).body, /1 新的结论[\s\S]*上半年收入 905 万元[\s\S]*\[1\][\s\S]*（待确认）[\s\S]*数据来源[\s\S]*2026 年报/)
    assert.deepEqual(seen(rewrite(html)), seen(html))
  })

  it('拒绝不认识的内容', () => {
    assert.throws(() => save(page('<p>x</p>'), () => [{ type: 'script' }]), /无法识别的内容/)
  })

  it('随机组合的内容：不改时源码不变，重新生成后看到的样子不变', () => {
    let seed = 20261224
    const random = (n: number) => {
      // mulberry32
      seed = (seed + 0x6d2b79f5) | 0
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
      return Math.floor((((x ^ (x >>> 14)) >>> 0) / 4294967296) * n)
    }
    const pick = <T>(list: T[]): T => list[random(list.length)]!
    const TEXTS = ['普通文字', '重点：', 'a*b*c', '&lt;b&gt;', 'a &amp;amp; b', '`反引号`', '中 文', '&nbsp;', ' 前后有空格 ', '换\n行', '"引号"', '=SUM(A1:B2)', '100%', '😀']
    const words = () => Array.from({ length: 1 + random(3) }, () => pick(TEXTS)).join(pick(['', ' ', '，']))
    const wraps: ((s: string) => string)[] = [
      (s) => `<strong>${s}</strong>`, (s) => `<em>${s}</em>`, (s) => `<del>${s}</del>`, (s) => `<u>${s}</u>`, (s) => `<code>${s}</code>`, (s) => `<a href="https://a.com/(x)?a=1&amp;b=2">${s}</a>`, (s) => `<a href="#锚点">${s}</a>`,
      (s) => `<span text-color="red">${s}</span>`, (s) => `<span background-color="light-green">${s}</span>`, (s) => `<mark>${s}</mark>`, (s) => `${s}<br>${words()}`, (s) => `<sup>${s}</sup>`,
      () => '<latex>a_1 &lt; b^2</latex>', () => '<time datetime="2026-12-31"></time>', () => '<time datetime="2026-12-31 18:30"></time>', () => '<time expire-time="1798700001234"></time>',
      () => '<cite type="user" user-id="ou_1">张三</cite>', () => '<cite type="doc" href="https://x.feishu.cn/docx/abcdefghijklmnop">说明</cite>',
    ]
    const inline = (depth = 0): string => Array.from({ length: 1 + random(3) }, () => (depth < 2 && random(2) ? pick(wraps)(inline(depth + 1)) : words())).join('')
    const many = (n: number, make: () => string) => Array.from({ length: 1 + random(n) }, make).join(pick(['', '\n']))
    let anchors = 0
    const anchor = () => ` id="锚点${anchors++ || ''}"`
    const look = () => pick(['', '', '', ' align="center"', ' background-color="light-yellow"'])
    const leaf: (() => string)[] = [
      () => `<p${look()}>${inline()}</p>`, () => `<p${look()}>${inline()}</p>`, () => { const n = 1 + random(9); return `<h${n}${random(3) ? '' : anchor()}${look()}>${words()}</h${n}>` },
      () => '<hr>', () => `<pre lang="${pick(['js', 'python', 'C++', ''])}"${random(3) ? '' : ' wrap'}${random(4) ? '' : ' caption="说明"'}><code>${pick(['a\n\n  b', '&lt;p&gt;\n', '\n\n空行开头', ''])}</code></pre>`,
      () => '<whiteboard type="mermaid">graph LR\n  A --&gt; B</whiteboard>', () => '<whiteboard type="svg"><svg width="9"><rect/></svg></whiteboard>',
      () => `<img src="./a.png"${random(2) ? ' width="300"' : ''}${random(2) ? ' caption="说[明]"' : ''}${random(3) ? '' : ' align="right"'}>`,
      () => '<p></p>', () => `<figure align="left"><svg width="9"><rect/></svg>${random(2) ? '<figcaption>图</figcaption>' : ''}</figure>`, () => '<svg width="9" xmlns="http://www.w3.org/2000/svg"><rect/></svg>',
      () => '<file src="./a.pdf"></file>', () => '<file src="./a.mp4" name="演示" view="preview"></file>', () => '<iframe src="https://www.bilibili.com/video/BV1xx411c7mD"></iframe>', () => '<chat-card chat-id="oc_1"></chat-card>', () => '<!-- 注释 -->', () => words(),
    ]
    const cell = (tag: string, extra = '') => `<${tag}${extra}>${random(4) ? (random(3) ? inline(1) : `<p>${words()}</p><p>${words()}</p>`) : ''}</${tag}>`
    const table = () => {
      const n = 1 + random(4)
      const cols = random(3) ? '' : `<colgroup>${'<col width="120">'.repeat(n)}</colgroup>`
      const merged = n > 2 && random(2) ? `<tr>${cell('td', ' colspan="2" rowspan="2"')}${Array.from({ length: n - 2 }, () => cell('td')).join('')}</tr><tr>${Array.from({ length: n - 2 }, () => cell('td')).join('')}</tr>` : ''
      return `<table>${random(4) ? '' : '<caption>表名</caption>'}${cols}<tr>${Array.from({ length: n }, () => cell(random(5) ? 'th' : 'td')).join('')}</tr>${merged}${many(3, () => `<tr>${cell(pick(['th', 'td']))}${Array.from({ length: n - 1 }, () => cell('td')).join('')}</tr>`)}</table>`
    }
    const sheet = () => `<table type="sheet"><tr><th>月份</th><th align="right">收入</th></tr><tr><td>一月</td><td>${pick(['1,200', '12%', '007'])}</td></tr><tr><td><a href="https://a.com/">链接</a></td><td align="center">=SUM(B2:B2)</td></tr></table>`
    const base = () => `<table type="base"><tr><th>任务</th><th type="select">状态</th><th type="date">截止</th><th type="progress">进度</th><th type="currency" currency="USD">钱</th><th type="multi-select">标签</th><th type="checkbox">好</th><th type="url">网址</th><th type="rating">分</th></tr>
      <tr><td>${words()}</td><td>${pick(['进行中', '完成'])}</td><td>${pick(['2026-12-31', '2026-12-31 18:00', ''])}</td><td>${pick(['60%', '0.333', '7%'])}</td><td>$1,200.5</td><td>甲、乙</td><td>${pick(['✓', ''])}</td><td><a href="https://a.com/x">网站</a></td><td>★★★</td></tr></table>`
    const block = (depth: number): string => {
      if (depth > 2 || random(3)) return pick(leaf)()
      const inner = () => many(3, () => block(depth + 1))
      return pick<() => string>([
        () => `<ul>${many(3, () => `<li${look()}>${random(5) ? inline(1) : ''}${random(3) ? '' : inner()}</li>`)}</ul>`,
        () => `<ol${random(3) ? '' : ' start="7"'}>${many(5, () => `<li${random(6) ? '' : ' value="3"'}>${random(3) ? inline(1) : `<p>${inline(1)}</p>${inner()}`}</li>`)}</ol>`,
        () => many(3, () => `<checkbox${random(2) ? ' done="true"' : ''}>${inline(1)}${random(4) ? '' : inner()}</checkbox>`),
        () => `<blockquote>${inner()}</blockquote>`, () => `<details${random(4) ? '' : ' open'}><summary>${pick([words(), `<h2${anchor()}>${words()}</h2>`])}</summary>${inner()}</details>`,
        () => `<callout emoji="${pick(['💡', '📌'])}"${pick(['', ' background-color="light-blue" border-color="blue"', ' background-color="red" text-color="gray"', ' border-color="green"'])}>${inner()}</callout>`,
        () => `<grid><column width-ratio="0.4">${inner()}</column><column width-ratio="0.6">${inner()}</column></grid>`, table, table, sheet, base,
        () => `<div>${inner()}</div>`, () => `<div align="right">${inner()}</div>`, () => `<dl><dt>词</dt><dd>${words()}</dd></dl>`,
      ])()
    }
    for (let i = 0; i < 2000; i++) {
      anchors = 0
      const html = page(many(6, () => block(0)))
      assert.equal(save(html), html, `第 ${i} 篇，没有改动`)
      // 整篇只有一个空段落，和空文档一样
      if (/^(<p class="blank"><\/p>)?$/.test(seen(html).body)) continue
      const again = rewrite(html)
      assert.deepEqual(seen(again), seen(html), `第 ${i} 篇\n${html}\n\n${again}`)
      assert.equal(rewrite(again), again, `第 ${i} 篇，再生成一次`)
      // 在最前面加一段，后面的段落都用原来的源码
      const added = save(html, (c) => [text('加一段'), ...c])
      assert.deepEqual(seen(added).body, `<p>加一段</p>${seen(html).body}`, `第 ${i} 篇，加一段\n${html}\n\n${added}`)
    }
  })
})
