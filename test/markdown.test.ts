import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fromMarkdown, toMarkdown } from '../src/format/markdown.ts'
import { parseCloudDoc } from '../src/format/parse.ts'
import { readSource } from '../src/format/source.ts'
import { CONTENT_DIR } from '../src/free/presets.ts'
import { page } from './helpers.ts'

/** 解析出的飞书文档内容，不含块编号和行号 */
const content = (html: string) => {
  const doc = parseCloudDoc(readSource(html), 'Asia/Shanghai')
  const read = (id: string): unknown => {
    const { block_id: _, children, local: { line: __, ...local }, ...rest } = doc.blocks.get(id)!
    return [rest, local, children.map(read)]
  }
  return { title: doc.title, palette: doc.palette, cover: doc.cover, blocks: doc.roots.map(read) }
}
const markdownOf = (body: string) => toMarkdown(page(body)).markdown
const htmlOf = (markdown: string) => fromMarkdown(page(''), { title: '测试', markdown, parts: [] }).html.match(/<body>\s*([\s\S]*?)\s*<\/body>/)![1]!

describe('Markdown 编辑', () => {
  it('内置模板来回转换后，飞书文档内容完全不变', () => {
    const dir = join(CONTENT_DIR, 'templates/feishu')
    for (const file of readdirSync(dir)) {
      const html = readFileSync(join(dir, file), 'utf8')
      const doc = toMarkdown(html)
      assert.deepEqual(content(fromMarkdown(html, doc).html), content(html), file)
      // 再转一次得到的文字相同，反复切换不会越变越乱
      assert.equal(toMarkdown(fromMarkdown(html, doc).html).markdown, doc.markdown, file)
    }
  })

  it('常用内容用普通的 Markdown 写法', () => {
    assert.equal(markdownOf('<h2 id="a">标题</h2><p><strong>重点：</strong>内容<br>第二行</p><ul><li>一<ul><li>二</li></ul></li></ul><checkbox done="true">做完</checkbox><checkbox>没做</checkbox>'),
      '## 标题 {#a}\n\n**重点：**内容\n第二行\n\n- 一\n  - 二\n\n* [x] 做完\n* [ ] 没做')
    assert.equal(markdownOf('<callout emoji="💡" background-color="light-blue" border-color="blue"><p>提示</p></callout>'), '::: 💡 blue\n提示\n:::')
    assert.equal(markdownOf('<img src="./a b.png" width="300" caption="说明">'), '![说明](<./a b.png>){width=300}')
    assert.equal(markdownOf('<table type="base"><tr><th>任务</th><th type="select">状态</th></tr><tr><td>a</td><td>完成</td></tr></table>'),
      '{type=base fields=text,select}\n| 任务 | 状态 |\n| --- | --- |\n| a | 完成 |')
  })

  it('手写的 Markdown 转成对应的标签，中文标点旁边的加粗也有效', () => {
    assert.equal(htmlOf('**重点：**内容，*强调*。'), '<p><strong>重点：</strong>内容，<em>强调</em>。</p>')
    assert.equal(htmlOf('价格 $5 到 $8，公式 $a<b$'), '<p>价格 $5 到 $8，公式 <latex>a&lt;b</latex></p>')
    assert.equal(htmlOf('- [ ] 待办\n- 普通'), '<checkbox>待办</checkbox>\n<ul>\n  <li>普通</li>\n</ul>')
    assert.equal(htmlOf('文字\n---'), '<p>文字</p>\n<hr>')
    assert.equal(htmlOf('::: grid 40 60\n左\n+++\n::: 💡\n右\n:::\n:::'), '<grid>\n<column width-ratio="0.4">\n<p>左</p>\n</column>\n<column width-ratio="0.6">\n<callout emoji="💡">\n<p>右</p>\n</callout>\n</column>\n</grid>')
    assert.equal(htmlOf('```mermaid\ngraph LR\n  A --> B\n```'), '<whiteboard type="mermaid">graph LR\n  A --&gt; B</whiteboard>')
    assert.equal(htmlOf('```js\n::: 不是容器\n<b>\n```'), '<pre lang="js"><code>::: 不是容器\n&lt;b&gt;</code></pre>')
  })

  it('表达不了的内容保留 HTML 原文，SVG 单独保存', () => {
    const table = '<table><tr><th>a</th><th>b</th></tr><tr><td colspan="2">合并</td></tr></table>'
    assert.equal(markdownOf(table), table)
    const svg = '<svg width="10" height="10"><rect width="10" height="10"/></svg>'
    const doc = toMarkdown(page(`<p>前</p>${svg}<p>后</p>`))
    assert.deepEqual([doc.markdown, doc.parts], ['前\n\n[[图 1]]\n\n后', [svg]])
    assert.ok(fromMarkdown(page(''), { ...doc, markdown: '[[图 1]]\n\n改过' }).html.includes(`${svg}\n<p>改过</p>`))
  })

  it('只替换标题和正文，其他设置不变；能定位到 Markdown 的行', () => {
    const base = '<!DOCTYPE html>\n<html>\n<head>\n<meta name="palette" content="bronze">\n<title>旧</title>\n<meta name="cover" content="./c.png">\n</head>\n<body>\n<p>旧</p>\n</body>\n</html>\n'
    const { html, lines } = fromMarkdown(base, { title: 'A & B', markdown: '# 一\n\n段落\n\n<marquee>x</marquee>\n', parts: [] })
    assert.equal(html, '<!DOCTYPE html>\n<html>\n<head>\n<meta name="palette" content="bronze">\n<title>A &amp; B</title>\n<meta name="cover" content="./c.png">\n</head>\n<body>\n<h1>一</h1>\n<p>段落</p>\n<marquee>x</marquee>\n</body>\n</html>\n')
    const [problem] = parseCloudDoc(readSource(html), 'Asia/Shanghai').problems
    assert.equal(lines[problem!.lines[0]! - 1], 5)
    // 省略了 html、head、body 标签的写法
    const bare = fromMarkdown('<title>旧</title><p>旧</p>', { title: '新', markdown: '新的', parts: [] }).html
    assert.deepEqual(content(bare), content('<title>新</title><p>新的</p>'))
  })

  it('随机组合的内容来回转换都不变', () => {
    let seed = 20261223
    const random = (n: number) => {
      // mulberry32
      seed = (seed + 0x6d2b79f5) | 0
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
      return Math.floor((((x ^ (x >>> 14)) >>> 0) / 4294967296) * n)
    }
    const pick = <T>(list: T[]): T => list[random(list.length)]!
    const TEXTS = [
      '普通文字', '重点：', '（括号）', 'a*b*c', '**不是加粗**', '_x_', '1. 不是列表', '- 不是列表', '# 不是标题', '&gt; 引用', '&lt;b&gt;', 'a &amp;amp; b', '$5 和 $8', '`反引号`', '[x](y)', '|竖线|',
      '~~波浪~~', '::: 冒号', '+++', '---', '===', '[[图 1]]', '{a=b}', '\\反斜杠\\', 'https://a.com/x_y', 'me@a.io', '100%', '=SUM(A1:B2)', '&nbsp;', '！', '[ ] 待办', '```', '$$', 'x^2', '中 文', 'www.a.com',
    ]
    const text = () => Array.from({ length: 1 + random(3) }, () => pick(TEXTS)).join(pick(['', ' ', '，']))
    const wraps: ((s: string) => string)[] = [
      (s) => `<strong>${s}</strong>`, (s) => `<em>${s}</em>`, (s) => `<del>${s}</del>`, (s) => `<u>${s}</u>`, (s) => `<code>${s}</code>`, (s) => `<a href="https://a.com/(x)?a=1&amp;b=2">${s}</a>`,
      (s) => `<span text-color="red">${s}</span>`, (s) => `${s}<br>${text()}`, () => '<latex>a_1 &lt; b^2</latex>', () => '<time datetime="2026-12-31"></time>', () => '<cite type="user" user-id="ou_1">张三</cite>',
    ]
    const inline = (depth = 0): string => Array.from({ length: 1 + random(3) }, () => (depth < 2 && random(2) ? pick(wraps)(inline(depth + 1)) : text())).join('')
    const many = (n: number, make: () => string) => Array.from({ length: 1 + random(n) }, make).join(pick(['', '\n']))
    const cells = (tag: string, n: number) => Array.from({ length: n }, () => `<${tag}>${random(4) ? inline(1) : ''}</${tag}>`).join('')
    const leaf: (() => string)[] = [
      () => `<p>${inline()}</p>`, () => `<p>${inline()}</p>`, () => `<h${1 + random(9)}${random(3) ? '' : ' id="锚点"'}>${text()}</h1>`.replace(/<h(\d)([\s\S]*)<\/h1>/, '<h$1$2</h$1>'),
      () => '<hr>', () => `<pre lang="${pick(['js', 'python', ''])}"><code>${pick(['a\n\n  b', '```\nx\n```', '::: x\n+++', '&lt;p&gt;\n'])}</code></pre>`,
      () => '<whiteboard type="mermaid">graph LR\n  A --&gt; B</whiteboard>', () => `<img src="./a.png"${random(2) ? ' width="300"' : ''}${random(2) ? ' caption="说[明]"' : ''}>`,
      () => '<p></p>', () => `<p align="center">${text()}</p>`, () => '<svg width="9"><rect/></svg>', () => '<file src="./a.pdf"></file>', () => '<!-- 注释 -->', () => text(),
    ]
    const table = () => {
      const n = 1 + random(4)
      return `<table${pick(['', ' type="sheet"', ' type="base"'])}>${random(3) ? '' : `<colgroup>${'<col width="120">'.repeat(n)}</colgroup>`}<tr>${cells(random(5) ? 'th' : 'td', n)}</tr>${many(3, () => `<tr>${random(4) ? '' : '<th>头</th>'}${cells('td', n)}</tr>`)}</table>`
    }
    const block = (depth: number): string => {
      if (depth > 2 || random(3)) return pick(leaf)()
      const inner = () => many(3, () => block(depth + 1))
      return pick<() => string>([
        () => `<ul>${many(3, () => `<li>${inline(1)}${random(3) ? '' : inner()}</li>`)}</ul>`,
        () => `<ol${random(3) ? '' : ' start="7"'}>${many(12, () => `<li>${random(3) ? inline(1) : `<p>${inline(1)}</p>${inner()}`}</li>`)}</ol>`,
        () => many(3, () => `<checkbox${random(2) ? ' done="true"' : ''}>${inline(1)}${random(4) ? '' : inner()}</checkbox>`),
        () => `<blockquote>${inner()}</blockquote>`, () => `<details${random(4) ? '' : ' open'}><summary>${text()}</summary>${inner()}</details>`,
        () => `<callout emoji="${pick(['💡', '📌'])}"${pick(['', ' background-color="light-blue" border-color="blue"', ' background-color="red"'])}>${inner()}</callout>`,
        () => `<grid><column width-ratio="0.4">${inner()}</column><column width-ratio="0.6">${inner()}</column></grid>`, table, () => `<div>${inner()}</div>`,
      ])()
    }
    let kept = 0
    const seen = new Set<string>()
    for (let i = 0; i < 1500; i++) {
      const html = page(many(5, () => block(0)))
      seen.add(html)
      const doc = toMarkdown(html)
      const back = fromMarkdown(html, doc).html
      assert.deepEqual(content(back), content(html), `第 ${i} 篇\n${html}\n\n${doc.markdown}\n\n${back}`)
      if (doc.markdown === html.match(/<body>([\s\S]*)<\/body>/)![1]!.trim() && /^<(p|ul|ol)\b(?! align|><\/p>)/.test(doc.markdown)) kept++
    }
    assert.ok(seen.size > 1300, `只有 ${seen.size} 篇不同的内容`)
    // 整篇退回 HTML 的情况应该很少（居中和空段落本来就要保留）
    assert.ok(kept <= 5, `整篇保留原文 ${kept} 次`)
  })
})
