import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import sharp from 'sharp'
import { paintSvg, paletteOf } from '../src/format/palettes.ts'
import { parseCloudDoc } from '../src/format/parse.ts'
import { readSource } from '../src/format/source.ts'
import { documentText } from '../src/format/text.ts'
import type { CloudDoc } from '../src/format/types.ts'
import { freeText, inspectFree } from '../src/free/page.ts'
import { SAMPLES_DIR, STYLES, TEMPLATES, templateSource } from '../src/free/presets.ts'
import { toFeishu } from '../src/switch/to-feishu.ts'
import { toFree } from '../src/switch/to-free.ts'
import { page, setup } from './helpers.ts'

const ZONE = 'Asia/Shanghai'
const parse = (html: string) => parseCloudDoc(readSource(html), ZONE)
const free = (body: string, css = '') => page(body, `<meta name="mode" content="free"><title>测试</title>${css && `<style>${css}</style>`}`)
const bodyOf = (html: string) => html.match(/<body>\n([\s\S]*)\n<\/body>/)![1]!
/** 换成飞书文档后的正文，同时确认没有不符合格式的地方 */
const feishu = (body: string, css = '') => {
  const { html, lost } = toFeishu(readSource(free(body, css)), '')
  assert.deepEqual(parse(html).problems.filter((p) => p.level === 'error'), [], html)
  return { body: bodyOf(html), lost, html }
}
const toPage = (body: string) => toFree(parse(page(body)), 'gazette', ZONE)

const svgText = (doc: CloudDoc) => [...doc.blocks.values()].map((b) => `${b.local.svg?.replace(/<[^>]*>/g, '') ?? ''}${b.image?.caption?.content ?? ''}`).join('')
/** a 里有、b 里没有的字 */
const missing = (a: string, b: string) => {
  const left = new Map<string, number>()
  for (const c of b.replace(/\s/g, '')) left.set(c, (left.get(c) ?? 0) + 1)
  return [...a.replace(/\s/g, '')].filter((c) => { const n = left.get(c) ?? 0; left.set(c, n - 1); return n <= 0 }).join('')
}

describe('自由排版换成飞书文档', () => {
  it('每个模板都能换，没有格式问题，文字一个不少', () => {
    for (const t of TEMPLATES.filter((x) => x.mode === 'free')) {
      const source = readSource(templateSource(t))
      const { html, lost } = toFeishu(source, 'grove')
      const doc = parse(html)
      assert.deepEqual([doc.problems, lost, doc.title, doc.palette], [[], [], source.title, 'grove'], t.name)
      assert.equal(missing(freeText(source), documentText(doc.blocks, doc.roots) + svgText(doc) + doc.title), '', t.name)
    }
  })
  it('预设的版式换成对应的内容', () => {
    assert.match(feishu('<dl class="facts"><div><dt>收入</dt><dd>12<small>万元</small></dd></div><div><dt>成本</dt><dd>8</dd></div></dl>').body, /^<grid><column><p><span text-color="gray">收入<\/span><\/p><p><strong><span text-color="blue">12<\/span><\/strong><\/p><p><span text-color="gray">万元/)
    assert.match(feishu('<ol class="steps"><li><h3>先做</h3><p>说明</p></li></ol>').body, /^<ol><li><p><strong>先做<\/strong><\/p><p>说明<\/p><\/li><\/ol>$/)
    assert.match(feishu('<ol class="timeline"><li><time>3 月</time><h3>开始</h3><p>说明</p></li></ol>').body, /<tr><td>3 月<\/td><td><p><strong>开始<\/strong><\/p><p>说明<\/p><\/td><\/tr>/)
    assert.match(feishu('<div class="split"><div><p>左</p></div><div><p>右</p></div></div>').body, /^<grid><column><p>左<\/p><\/column><column><p>右<\/p><\/column><\/grid>$/)
    assert.match(feishu('<aside class="note warn"><p>小心</p></aside>').body, /^<callout emoji="❗" background-color="light-red" border-color="red"><p>小心<\/p><\/callout>$/)
    assert.match(feishu('<p><span class="tag">进行中</span></p>').body, /<span background-color="light-blue">进行中<\/span>/)
    const bars = feishu('<ul class="bars"><li style="--v:50"><span>甲</span><b>5</b></li></ul>').body
    assert.match(bars, /^<svg[\s\S]*甲[\s\S]*fill="var\(--ramp-4\)"[\s\S]*5<\/text><\/svg>$/)
  })
  it('五个数字分成两行，不会剩下单独一个', () => {
    const fact = (n: number) => `<div><dt>名${n}</dt><dd>${n}</dd></div>`
    const { body } = feishu(`<dl class="facts">${[1, 2, 3, 4, 5].map(fact).join('')}</dl>`)
    assert.deepEqual(body.split('</grid>').slice(0, 2).map((g) => g.match(/<column>/g)!.length), [3, 2])
  })
  it('标题从一级开始，换行合并；和文档标题相同的主标题不重复', () => {
    const { body } = feishu('<header class="cover"><h1>测<br>试</h1></header><section id="join"><h2>天黑<br>就开场</h2><h3>细节</h3></section><p class="actions"><a class="button" href="#join">报名</a><a href="#none">没有目标</a></p>')
    assert.equal(body, '<h1 id="join">天黑就开场</h1>\n<h2>细节</h2>\n<p><a href="#join">报名</a>　没有目标</p>')
  })
  it('放不进容器的内容移到后面，表格里的表格只留文字', () => {
    assert.match(feishu('<aside class="note"><p>一</p><pre>code</pre><p>二</p></aside>').body, /^<callout[^>]*><p>一<\/p><p>二<\/p><\/callout>\n<pre><code>code<\/code><\/pre>$/)
    assert.doesNotMatch(feishu('<table><tr><td><table><tr><td>里</td></tr></table></td><td>外</td></tr></table>').body, /<table>.*<table>/)
    assert.equal(feishu('<div class="split"><div class="split"><p>一</p><p>二</p></div><p>三</p></div>').body.match(/<grid>/g)!.length, 1)
  })
  it('自己设计的网页保留内容，说明丢了什么', () => {
    const { body, lost } = feishu(
      `<nav><a href="#a">一</a></nav><div class="hero"><div class="kicker">小字</div><h1>测试</h1></div>
      <a class="card" href="https://example.com/x"><h3>卡片</h3><p>整块都是链接</p></a>
      <div class="stat"><span class="n">42</span></div><form><input name="q"><select><option>选项</option></select><button>提交</button></form>
      <canvas></canvas><svg width="20" height="20"><path d="M0 0"/></svg><video src="./a.mp4"></video><script>draw()</script><p hidden>看不见</p>`,
      '.hero{background:url(./bg.png)}',
    )
    assert.match(body, /<p>小字<\/p>/)
    assert.match(body, /<h1><a href="https:\/\/example.com\/x">卡片<\/a><\/h1>\n<p><a href="https:\/\/example.com\/x">整块都是链接<\/a><\/p>/)
    assert.match(body, /<p>42<\/p>[\s\S]*<file src=".\/a.mp4" view="preview"><\/file>/)
    assert.doesNotMatch(body, /选项|看不见|<svg/)
    assert.deepEqual([...lost].sort(), ['画布上的图', '背景图片', '脚本和交互效果', '自己写的样式', '表单'].sort())
  })
  it('图里用到的样式和变量都写进图里，转成图片不会变黑', async () => {
    const { html } = feishu('<div class="chart"><svg viewBox="0 0 100 50" class="plot"><rect class="bar" width="50" height="40"/><circle r="4" fill="var(--brand)"/><path stroke="currentColor" d="M0 0L9 9"/><rect fill="color-mix(in srgb,var(--accent) 50%,var(--bg))" width="9" height="9"/></svg></div>', ':root{--brand:var(--base);--base:#ff0088}.chart .bar{fill:#00aa44}.other{color:red}')
    const svg = [...parse(html).blocks.values()][0]!.local.svg!
    assert.match(svg, /<style>\.bar\{fill:#00aa44\}<\/style><rect x="0" y="0" width="100" height="50" fill="var\(--paper\)">/)
    assert.match(svg, /fill="#ff0088"[\s\S]*stroke="var\(--ink\)"[\s\S]*fill="var\(--ramp-3\)"/)
    const { data, info } = await sharp(Buffer.from(paintSvg(svg, paletteOf('')))).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const at = (20 * info.width + 30) * info.channels
    assert.deepEqual([...data.subarray(at, at + 3)], [0, 0xaa, 0x44])
  })
})

describe('飞书文档换成自由排版', () => {
  it('每个模板和示例都能换成每种风格，除了公式一个字不少', () => {
    const sources = [...TEMPLATES.filter((t) => t.mode === 'feishu').map((t) => templateSource(t)), readFileSync(join(SAMPLES_DIR, 'intro.html'), 'utf8')]
    for (const html of sources) {
      const doc = parse(html)
      for (const { name } of STYLES) {
        const source = readSource(toFree(doc, name, ZONE).html)
        assert.deepEqual([inspectFree(source).problems, source.mode, source.style, source.title], [[], 'free', name, doc.title])
        const formulas = [...doc.blocks.values()].flatMap((b) => b.local.sheet?.rows.flat().filter((c) => typeof c.value === 'object').map((c) => c.text) ?? []).join('')
        assert.equal(missing(missing(documentText(doc.blocks, doc.roots), freeText(source)), formulas), '')
      }
    }
  })
  it('用上风格里的版式', () => {
    const { html } = toPage(`<p>一句导语</p><h2>数据</h2>
      <grid><column><p><span text-color="gray">收入</span></p><p><b>12</b></p></column><column><p><span text-color="gray">成本</span></p><p><b>8</b></p></column></grid>
      <ol><li><b>先做</b><p>说明</p></li><li><b>再做</b><p>说明</p></li></ol>
      <callout background-color="light-red"><p>风险</p></callout><checkbox done="true">完成</checkbox>
      <table><tr><th>名称</th><th>数量</th></tr><tr><td>甲</td><td>1,200</td></tr></table>
      <hr><p><span text-color="gray">页脚</span></p>`)
    assert.match(html, /<header class="cover">\n {2}<h1>测试<\/h1>\n {2}<p class="lead">一句导语<\/p>\n<\/header>/)
    assert.match(html, /<h2>数据<\/h2>\n<dl class="facts"><div><dt>收入<\/dt><dd>12<\/dd><\/div>/)
    assert.match(html, /<ol class="steps"><li><h3>先做<\/h3><p>说明<\/p><\/li>/)
    assert.match(html, /<aside class="note warn"><p>风险<\/p><\/aside>\n<ul[^>]*><li><input type="checkbox" disabled checked> 完成/)
    assert.match(html, /<th class="num">数量<\/th>[\s\S]*<td class="num">1,200<\/td>/)
    assert.match(html, /<footer><p>页脚<\/p><\/footer>/)
  })
  it('正文里的尖括号和引号不会变成标签', () => {
    const { html } = toPage('<p>a &lt;script&gt;alert(1)&lt;/script&gt; "b"</p><pre><code>&lt;b&gt;</code></pre>')
    assert.doesNotMatch(html, /<script|<b>/)
  })
  it('改过之后再换回来，提及、日期、公式、附件、画板和内嵌网页都还在', () => {
    const body = '<h1 id="a">一</h1><p><cite type="user" user-id="ou_abc">小林</cite> <time datetime="2026-12-31 18:00"></time> <latex>x^2</latex> <a href="#a">跳转</a></p><file src="./a.pdf" name="报告.pdf"></file><whiteboard type="mermaid">graph LR\n  A --> B</whiteboard><iframe src="https://www.bilibili.com/video/BV1xx411c7mD"></iframe><p><span text-color="red">红</span><span background-color="light-green">绿</span></p>'
    const back = parse(toFeishu(readSource(toPage(body).html), '').html)
    const kinds = (doc: CloudDoc) => [...doc.blocks.values()].map((b) => [b.block_type, b.text?.elements, b.file, b.iframe, b.local.diagram, b.local.anchor, b.local.src])
    assert.deepEqual([back.problems, kinds(back)], [[], kinds(parse(page(body)))])
  })
})

describe('随机内容', () => {
  /** 固定种子，失败时能重现 */
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
  const make = (next: () => number) => {
    let count = 0
    const pick = <T>(list: T[]): T => list[Math.floor(next() * list.length)]!
    const word = () => `字${++count}${pick(['&amp;', '，', ' a', ''])}`
    const inline = (depth: number): string => pick([word, word, () => `<b>${word()}</b>`, () => `<a href="https://example.com/${count}">${word()}</a>`, () => `<span class="tag">${word()}</span>`, () => `<code>${word()}</code>`, () => `<small>${depth > 0 ? inline(depth - 1) : word()}</small>`, () => `<time>${word()}</time>`])()
    const some = (depth: number, max = 3) => Array.from({ length: 1 + Math.floor(next() * max) }, () => block(depth - 1)).join('')
    const wraps: [string, string][] = [
      ['<aside class="note">', '</aside>'], ['<blockquote>', '</blockquote>'], ['<div class="any">', '</div>'], ['<details><summary>开</summary>', '</details>'], ['<section>', '</section>'], ['<figure>', '<figcaption>图</figcaption></figure>'], ['<a href="https://example.com/">', '</a>'],
      ['<table><tr><td>', '</td><td>格</td></tr></table>'], ['<ul><li>', '</li></ul>'], ['<ol class="steps"><li>', '</li><li><h3>步</h3></li></ol>'], ['<div class="items"><article>', '</article><article><h3>项</h3></article></div>'], ['<div class="split"><div>', '</div><div>右</div></div>'], ['<dl class="facts"><div><dt>名</dt><dd>1</dd></div><div>', '</div></dl>'], ['<ol class="timeline"><li><time>时</time>', '</li></ol>'],
    ]
    const block = (depth: number): string => {
      if (depth <= 0 || next() < 0.35) return pick([() => `<p>${inline(1)}${inline(1)}</p>`, () => inline(1), () => `<h${1 + Math.floor(next() * 5)}>${word()}</h1>`.replace(/<h(\d)>(.*)<\/h1>/, '<h$1>$2</h$1>'), () => '<hr>', () => `<pre>${word()}</pre>`, () => '<img src="./a.png">', () => '<ul class="bars"><li style="--v:40"><span>条</span><b>4</b></li></ul>'])()
      const [open, close] = pick(wraps)
      return open + some(depth) + close
    }
    return free(Array.from({ length: 4 }, () => block(4)).join(''))
  }
  const plain = (text: string) => text.replace(/[\s　]/g, '')

  it('任意嵌套都能换成合格的飞书文档，再换回来，文字一个不少', () => {
    const seen = new Set<string>()
    for (let seed = 1; seed <= 400; seed++) {
      const html = make(random(seed * 7919))
      seen.add(html)
      const words = [...plain(freeText(readSource(html))).matchAll(/字\d+/g)].map((m) => m[0])
      const cloud = toFeishu(readSource(html), '')
      const doc = parse(cloud.html)
      assert.deepEqual(doc.problems.filter((p) => p.level === 'error'), [], `种子 ${seed}\n${html}\n${cloud.html}`)
      const text = plain(documentText(doc.blocks, doc.roots) + doc.title)
      const back = plain(freeText(readSource(toFree(doc, 'grid', ZONE).html)))
      for (const w of words) {
        const whole = new RegExp(`${w}(?!\\d)`)
        assert.match(text, whole, `种子 ${seed} 换成飞书文档少了 ${w}\n${html}\n${cloud.html}`)
        assert.match(back, whole, `种子 ${seed} 换回自由排版少了 ${w}\n${html}`)
      }
    }
    assert.ok(seen.size > 390)
  })
})

describe('切换', () => {
  const using = async (run: (t: Awaited<ReturnType<typeof setup>>) => Promise<unknown>) => {
    const t = await setup()
    try {
      await run(t)
    } finally {
      t.close()
    }
  }
  const change = (t: Awaited<ReturnType<typeof setup>>, id: string, mode: string, extra = {}) => t.api('POST', `/documents/${id}/mode`, { mode, ...extra })
  const sourceOf = async (t: Awaited<ReturnType<typeof setup>>, id: string) => (await t.api('GET', `/documents/${id}/source`)).text

  it('没有改过就原样切回去，换外观不算改过', () => using(async (t) => {
    const html = page('<h1>一</h1><p>正文</p><img src="./a.svg">')
    const { json: doc } = await t.api('POST', '/documents', { html })
    await t.api('PUT', `/documents/${doc.id}/files?ref=${encodeURIComponent('./a.svg')}`, new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>'))
    const { json: now } = await change(t, doc.id, 'free', { style: 'night' })
    assert.deepEqual([now.mode, now.style, now.lost, now.id], ['free', 'night', [], doc.id])
    assert.match(await (await t.request(`/d/${doc.id}/raw`)).text(), /<img src="data:image\/svg/)
    assert.equal((await t.api('PUT', `/documents/${doc.id}/style`, { style: 'grid' })).json.style, 'grid')
    const { json: back } = await change(t, doc.id, 'feishu')
    assert.equal(await sourceOf(t, doc.id), html)
    assert.equal(back.updated_at, doc.updated_at)
    assert.match(await (await t.request(`/d/${doc.id}/`)).text(), /assets\/\w+\.svg/)
    assert.equal((await change(t, doc.id, 'free')).json.style, 'grid')
  }))

  it('改过之后要选择用哪一版，两种都不会丢掉现在的内容', () => using(async (t) => {
    const { json: doc } = await t.api('POST', '/documents', { html: templateSource(TEMPLATES.find((x) => x.name === 'story')!) })
    const original = await sourceOf(t, doc.id)
    await change(t, doc.id, 'feishu')
    const edited = (await sourceOf(t, doc.id)).replace('<h1>现在</h1>', '<h1>后来</h1>')
    await t.api('PUT', `/documents/${doc.id}`, { html: edited })
    assert.deepEqual([(await change(t, doc.id, 'free')).error.code, (await t.api('GET', `/documents/${doc.id}`)).json.mode], ['EDITED', 'feishu'])
    await change(t, doc.id, 'free', { use: 'layout' })
    assert.equal(await sourceOf(t, doc.id), original)
    await change(t, doc.id, 'feishu')
    assert.equal(await sourceOf(t, doc.id), edited)
    await t.api('PUT', `/documents/${doc.id}`, { html: edited.replace('后来', '最后') })
    assert.equal((await change(t, doc.id, 'free', { use: 'content' })).json.style, 'night')
    assert.match(await sourceOf(t, doc.id), /<h2>最后<\/h2>[\s\S]*<dl class="facts">/)
  }))

  it('自由排版切换后就能转成飞书文档；来回切换不会要求重新同步', () => using(async (t) => {
    await t.login()
    const { json: doc } = await t.api('POST', '/documents', { html: templateSource(TEMPLATES.find((x) => x.name === 'report')!) })
    assert.match((await t.publish(doc.id)).error.hint, /aipage switch/)
    await change(t, doc.id, 'feishu')
    const { json: done } = await t.publish(doc.id)
    assert.deepEqual([done.cloud.state, done.cloud.outdated, done.cloud.notes], ['ready', false, undefined])
    await change(t, doc.id, 'free')
    assert.equal((await change(t, doc.id, 'feishu')).json.cloud.outdated, false)
  }))

  it('网页上切换过，再次提交本地文件时，网页上的那一版会留着', () => using(async (t) => {
    writeFileSync(join(t.home, 'a.html'), page('<p>第一版</p>'))
    const { json: doc } = await t.cli(['push', 'a.html'])
    const switched = await t.cli(['switch', doc.id, 'free', '--style', 'manual'])
    assert.deepEqual([switched.code, switched.json.mode, switched.json.style], [0, 'free', 'manual'])
    const web = await sourceOf(t, doc.id)
    writeFileSync(join(t.home, 'a.html'), page('<p>第二版</p>'))
    assert.deepEqual([(await t.cli(['push', 'a.html'])).json.mode, (await t.cli(['switch', doc.id, 'free'])).error.code], ['feishu', 'EDITED'])
    await t.cli(['switch', doc.id, 'free', '--use', 'layout'])
    assert.equal(await sourceOf(t, doc.id), web)
    assert.equal((await t.cli(['switch', doc.id])).code, 2)
    assert.equal((await t.cli(['switch', doc.id, 'word'])).error.code, 'INVALID_ARGUMENT')
  }))

  it('流程图在自由排版里也能显示，导出的网页不依赖服务', () => using(async (t) => {
    const { json: doc } = await t.api('POST', '/documents', { html: page('<p>图</p><whiteboard type="mermaid">graph LR\n  A --> B</whiteboard>') })
    await change(t, doc.id, 'free')
    const [preview, thumb, exported] = await Promise.all([`/d/${doc.id}/raw`, `/d/${doc.id}/raw?thumb=1`, `/api/v1/documents/${doc.id}/export`].map(async (path) => (await t.request(path)).text()))
    assert.match(preview!, /<script src="\/static\/mermaid\.min\.js">/)
    assert.doesNotMatch(thumb!, /<script/)
    assert.ok(exported!.length > 500_000 && !exported!.includes('/static/'))
  }))
})
