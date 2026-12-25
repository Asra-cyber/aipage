import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { findBrowser } from '../src/cli/browser.ts'
import { slices } from '../src/cli/layout.ts'
import { page, setup } from './helpers.ts'

const hasBrowser = (() => {
  try {
    return Boolean(findBrowser())
  } catch {
    return false
  }
})()

describe('长图切分', () => {
  it('切在段落之间，首尾相接，不超过上限', () => {
    const solid: [number, number][] = Array.from({ length: 40 }, (_, i) => [i * 100 + 10, i * 100 + 90])
    const parts = slices(4000, solid, 1500)
    assert.equal(parts[0]!.top, 0)
    assert.equal(parts.at(-1)!.top + parts.at(-1)!.height, 4000)
    parts.forEach((p, i) => {
      assert.ok(p.height <= 1500 && p.height > 0)
      if (i) assert.equal(p.top, parts[i - 1]!.top + parts[i - 1]!.height)
      assert.ok(!solid.some(([a, b]) => a < p.top && b > p.top), `切断了内容：${p.top}`)
    })
    // 没有合适的位置时直接切
    assert.deepEqual(slices(3000, [[0, 3000]], 1500), [{ top: 0, height: 1500 }, { top: 1500, height: 1500 }])
  })
})

describe('截图和排版检查', { skip: hasBrowser ? false : '这台电脑上没有浏览器' }, () => {
  let t: Awaited<ReturnType<typeof setup>>
  before(async () => void (t = await setup()))
  after(() => t.close())
  const shot = async (name: string, html: string, ...args: string[]) => {
    writeFileSync(join(t.home, name), html)
    const r = await t.cli(['shot', name, ...args])
    assert.equal(r.code, 0, r.stderr)
    return r.json
  }

  it('飞书文档：图里的字太小、重叠、超出边界，流程图写错，表格太窄，都指出行号', async () => {
    const r = await shot('a.html', page(`
<p>正常的一段</p>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2400 300"><text x="40" y="80" font-size="16">很小的字</text><text x="600" y="150" font-size="60">重叠的文字甲</text><text x="700" y="160" font-size="60">重叠的文字乙</text><text x="2250" y="250" font-size="60">超出去的文字</text></svg>
<whiteboard type="mermaid">graph LR
A[开始(一)] --> B{结束</whiteboard>
<table><colgroup><col width="60"><col width="760"></colgroup><tr><td>这一列放了很长很长的一段说明文字</td><td>短</td></tr></table>
<details><summary>折叠</summary><p>折叠的内容不参与检查</p></details>`), '-o', 'out/a.png')
    assert.equal(r.files.length, 1)
    assert.ok(r.files[0].endsWith('/out/a.png'))
    assert.deepEqual([...readFileSync(r.files[0]).subarray(1, 4)].map((c) => String.fromCharCode(c)).join(''), 'PNG')
    const found = r.problems.map((p: any) => [p.message.slice(0, 6), p.lines[0]])
    for (const want of [['图里的字太小', 3], ['图里的文字重', 3], ['图里的文字超', 3], ['流程图没有画', 4], ['表格有一列太', 6]]) assert.ok(found.some((f: any) => f[0] === want[0] && f[1] === want[1]), `没有查出 ${want}：${JSON.stringify(found)}`)
    assert.equal(found.length, 5)
  })

  it('自由排版：超出屏幕、文字显示不全、重叠、脚本出错；长页面切成几张', async () => {
    const r = await shot('b.html', page(`
<div style="width:1500px">太宽的一块</div>
<p style="width:120px;height:24px;overflow:hidden;white-space:nowrap">这句话会被裁掉一大半看不全</p>
<h1 style="position:absolute;top:200px;left:40px">第一个标题</h1>
<h2 style="position:absolute;top:208px;left:60px">压上来的标题</h2>
<div style="height:2600px"></div><script>nothing.here()</script>`, '<title>页</title><meta name="mode" content="free"><style>p{}</style>'))
    assert.ok(r.files.length >= 2 && r.files.every((f: string) => existsSync(f)))
    const all = r.problems.map((p: any) => `${p.message}@${p.lines.join()}`).join('\n')
    for (const want of [/^有内容超出屏幕 \d+ 像素（<div>）@2$/m, /^手机上有内容超出屏幕/m, /文字显示不全.*@3$/m, /文字重叠.*@5$/m, /网页脚本出错：ReferenceError/]) assert.match(all, want)
  })

  it('没有问题的文档不误报', async () => {
    assert.deepEqual((await shot('c.html', page('<h1>标题</h1><p>内容</p><whiteboard type="mermaid">graph LR\nA[开始] --> B[结束]</whiteboard><table><tr><th>名称</th><th>数量</th></tr><tr><td>甲</td><td>1</td></tr></table>'))).problems, [])
  })

  it('参数不对、找不到浏览器时说明原因', async () => {
    assert.equal((await t.cli(['shot', 'c.html', '--width', '20'])).code, 2)
    process.env.AIPAGE_BROWSER = '/没有/这个'
    const r = await t.cli(['shot', 'c.html'])
    delete process.env.AIPAGE_BROWSER
    assert.equal(r.error.code, 'NO_BROWSER')
  })
})
