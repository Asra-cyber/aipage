import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { colorFlowchart } from '../src/format/diagram.ts'
import { contrast, PALETTES, paintSvg, paletteCss, paletteOf } from '../src/format/palettes.ts'
import { parseCloudDoc } from '../src/format/parse.ts'
import { renderCloudDoc } from '../src/format/render.ts'
import { readSource, setMeta } from '../src/format/source.ts'
import { page, setup } from './helpers.ts'

describe('配色', () => {
  it('每套的浅色和深色都看得清', () => {
    const slots = [1, 2, 3, 4, 5, 6]
    const pairs: [string, string, number][] = [
      ['ink', 'paper', 11], ['title', 'paper', 9], ['ink-2', 'paper', 4.5], ['ink-2', 'ground', 4.5], ['ink-3', 'paper', 3],
      ['accent', 'paper', 4.5], ['accent', 'fill', 4.5], ['accent', 'accent-soft', 4.5], ['on-button', 'button', 4.5], ['on-button', 'button-hover', 4.5], ['danger', 'paper', 4.5],
      ['fc-7', 'paper', 4.5], ['fc-7', 'block-14', 4.5], ['d-node-ink', 'd-node', 7], ['d-decision-ink', 'd-decision', 7], ['d-terminal-ink', 'd-terminal', 4.5],
      ...slots.flatMap((n): [string, string, number][] => [
        [`label-${n}`, `tint-${n}`, 4.5], ['ink', `tone-${n}`, 4.5], [`fc-${n}`, 'paper', 4.5], [`fc-${n}`, `block-${n}`, 4.5], [`fc-${n}`, `block-${n + 7}`, 4.5], ['ink', `bg-${n}`, 7], ['ink', `bg-${n + 7}`, 4.5],
        ['ink', `block-${n}`, 9], ['ink', `block-${n + 7}`, 7], ['accent', `block-${n}`, 4.5],
      ]),
    ]
    for (const p of PALETTES) {
      for (const [a, b, least] of pairs) {
        for (const mode of [0, 1] as const) {
          const value = contrast(p.colors[a]![mode], p.colors[b]![mode])
          assert.ok(value >= least, `${p.label} ${mode ? '深色' : '浅色'} ${a} 在 ${b} 上只有 ${value.toFixed(2)}`)
        }
      }
    }
  })
  it('换配色只改变图表和部分文字，页面底色、表格和高亮块不变', () => {
    const changed = Object.keys(PALETTES[0]!.colors).filter((k) => new Set(PALETTES.map((p) => p.colors[k]![0])).size > 1)
    assert.ok(changed.every((k) => /^(?:title|accent|accent-soft|spark|button|button-hover|(?:fc|ramp|tint|tone|label)-\d|d-[\w-]+|red|orange|yellow|green|blue|purple)$/.test(k)), changed.join(' '))
    assert.ok(PALETTES.every((p) => p.colors.paper![0] === '#ffffff'))
  })
  it('单色渐变由浅到深，深色模式相反', () => {
    for (const p of PALETTES) {
      const light = [1, 2, 3, 4, 5, 6].map((n) => contrast(p.colors[`ramp-${n}`]![0], '#ffffff'))
      const dark = [1, 2, 3, 4, 5, 6].map((n) => contrast(p.colors[`ramp-${n}`]![1], '#000000'))
      assert.deepEqual(light, light.toSorted((a, b) => a - b), p.name)
      assert.deepEqual(dark, dark.toSorted((a, b) => a - b), p.name)
    }
  })
  it('样式表用到的颜色变量都有定义', async () => {
    const { readFileSync } = await import('node:fs')
    const defined = new Set([...Object.keys(PALETTES[0]!.colors), 'sans', 'mono', 'scale', 'field', 'on'])
    for (const file of ['article.css', 'app.css']) {
      const css = readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8')
      const own = new Set([...css.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]!))
      const unknown = [...css.matchAll(/var\(--([\w-]+)/g)].map((m) => m[1]!).filter((n) => !defined.has(n) && !own.has(n))
      assert.deepEqual([...new Set(unknown)], [], file)
    }
    assert.match(paletteCss(PALETTES[0]!), /^:root\{--paper:light-dark\(#[0-9a-f]{6},#[0-9a-f]{6}\)/)
  })
  it('SVG 里的变量换成实际颜色，不认识的保留', () => {
    const p = paletteOf('sunset')
    assert.equal(paintSvg('<a fill="var(--ramp-3)" stroke="var(--mine, red)"/>', p), `<a fill="${p.colors['ramp-3']![0]}" stroke="var(--mine, red)"/>`)
  })
  it('用了配色变量的图，深浅色各有一张', () => {
    const show = (svg: string) => {
      const doc = parseCloudDoc(readSource(page(svg)), 'Asia/Shanghai')
      return renderCloudDoc(doc, { timeZone: 'Asia/Shanghai', asset: () => undefined }).html.match(/class="on-(?:light|dark)"/g)?.length ?? 0
    }
    assert.equal(show('<svg width="4" height="4"><rect fill="var(--paper)" width="4" height="4"/></svg>'), 2)
    assert.equal(show('<svg width="4" height="4"><rect fill="red" width="4" height="4"/></svg>'), 0)
  })
  it('修改源码里的设置，不影响其他内容', () => {
    const html = page('<p>x</p>')
    const added = setMeta(html, 'palette', 'iris')
    assert.equal(readSource(added).palette, 'iris')
    assert.equal(readSource(setMeta(added, 'palette', 'grove')).palette, 'grove')
    assert.equal(setMeta(added, 'palette', ''), html)
  })
})

describe('流程图配色', () => {
  const p = paletteOf('')
  it('按形状区分节点、判断和起止，标签里的括号不会被当成节点', () => {
    const out = colorFlowchart('graph LR\n  A([开始]) --> B{是否(可以)通过}\n  B -->|是| C[调用 foo(bar)]\n  subgraph S [分组]\n  D["写 [x]"]\n  end\n  C-->D & E{{六边形}}', p)
    assert.match(out, /class A cterminal/)
    assert.match(out, /class B cdecision/)
    assert.match(out, /class C,D,E cnode/)
    assert.ok(!/class [^\n]*(foo|S\b)/.test(out))
  })
  it('作者写过样式的、不是流程图的，都不改', () => {
    for (const code of ['graph LR\n  A-->B\n  style A fill:#f00', 'graph LR\n  A:::x-->B', 'sequenceDiagram\n  A->>B: 好', 'mindmap\n  root((x))']) assert.equal(colorFlowchart(code, p), code)
  })
})

describe('选择配色', () => {
  it('跟随文档保存，网页、导出和图都使用它；默认设置用于新文档', async () => {
    const t = await setup()
    try {
      await t.login()
      const css = paletteCss(paletteOf('iris'))
      const html = page('<whiteboard>graph LR\n  A[一] --> B{二}</whiteboard><svg width="4" height="4"><rect fill="var(--ramp-4)" width="4" height="4"/></svg>')
      const { json: doc } = await t.api('POST', '/documents', { html })
      assert.equal(doc.palette, 'indigo')
      const cloud = async () => (await t.publish(doc.id)).json.cloud
      assert.equal((await cloud()).state, 'ready')
      const changed = await t.api('PUT', `/documents/${doc.id}/palette`, { palette: 'iris' })
      assert.deepEqual([changed.json.palette, changed.json.cloud.outdated], ['iris', true])
      assert.ok((await (await t.request(`/d/${doc.id}/`)).text()).includes(css))
      assert.ok((await t.api('GET', `/documents/${doc.id}/export`)).text.includes(css))
      await cloud()
      const sent = [...t.mock.boards.values()].at(-1)!.code
      assert.ok(sent.includes(paletteOf('iris').colors['d-decision']![0]) && sent.startsWith('graph LR\n  A[一]'))
      assert.equal((await t.api('PUT', `/documents/${doc.id}/palette`, { palette: 'nope' })).status, 400)

      const { json: plain } = await t.api('POST', '/documents', { html: page('<p>没有图</p>') })
      await t.publish(plain.id)
      assert.equal((await t.api('PUT', `/documents/${plain.id}/palette`, { palette: 'sunset' })).json.cloud.outdated, false, '没有图时换配色不需要重新同步')

      await t.api('PUT', '/settings', { palette: 'grove' })
      assert.match((await t.cli(['guide'])).stdout, /用户选定了「雾林」/)
      assert.equal(readSource((await t.cli(['new', '-', '--template', 'weekly'])).stdout).palette, 'grove')
      assert.equal(readSource((await t.cli(['new', '-', '--palette', 'bronze'])).stdout).palette, 'bronze')
    } finally {
      t.close()
    }
  })
})
