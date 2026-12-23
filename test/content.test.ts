import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { parseCloudDoc } from '../src/format/parse.ts'
import { readSource } from '../src/format/source.ts'
import { inspectFree } from '../src/free/page.ts'
import { CONTENT_DIR, STYLES, styleCss, TEMPLATES, templateSource } from '../src/free/presets.ts'
import { guide } from '../src/guide.ts'

const names = (dir: string, ext: string) => readdirSync(join(CONTENT_DIR, dir)).filter((f) => f.endsWith(ext)).map((f) => f.slice(0, -ext.length)).sort()

describe('可以公开的内容', () => {
  const root = join(import.meta.dirname, '..')
  const skip = new Set(['node_modules', 'dist', 'data', '.git', '.env', '.claude', '.idea', '.vscode'])
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (skip.has(e.name) ? [] : e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))

  it('依赖都从公开的 npm 源下载', () => {
    const hosts = new Set([...readFileSync(join(root, 'package-lock.json'), 'utf8').matchAll(/"resolved": "https?:\/\/([^/]+)/g)].map((m) => m[1]))
    assert.deepEqual([...hosts], ['registry.npmjs.org'])
  })

  it('没有本机路径、真实的应用 ID、密钥和邮箱', () => {
    const rules = [/\/Users\/[a-z]/, /\/home\/[a-z]/, /\bcli_[0-9a-f]{16}\b/, /\b(?:ou|on|oc)_[0-9a-f]{32}\b/, /-----BEGIN [A-Z ]*PRIVATE KEY/, /[\w.+-]+@[\w-]+\.(?:com|cn|net)\b/]
    const found = walk(root)
      .filter((file) => /\.(?:ts|js|json|css|md|html|sh|svg|example)$/.test(file) && !file.endsWith('package-lock.json'))
      .flatMap((file) => readFileSync(file, 'utf8').split('\n').flatMap((line, i) => (rules.some((r) => r.test(line)) ? [`${file}:${i + 1}`] : [])))
    assert.deepEqual(found, [])
  })
})

describe('模板和风格', () => {
  it('清单和文件一一对应', () => {
    assert.deepEqual(names('styles', '.css'), [...STYLES.map((s) => s.name), 'base'].sort())
    for (const mode of ['feishu', 'free'] as const) assert.deepEqual(names(`templates/${mode}`, '.html'), TEMPLATES.filter((t) => t.mode === mode).map((t) => t.name).sort())
  })
  it('每个模板都没有任何问题', () => {
    for (const t of TEMPLATES) {
      const source = readSource(templateSource(t))
      assert.equal(source.mode, t.mode, t.name)
      assert.deepEqual(t.mode === 'free' ? inspectFree(source).problems : parseCloudDoc(source, 'Asia/Shanghai').problems, [], t.name)
    }
  })
  it('自由排版的模板可以换成任意风格', () => {
    for (const t of TEMPLATES.filter((x) => x.mode === 'free')) for (const s of STYLES) assert.equal(readSource(templateSource(t, s.name)).style, s.name)
  })
  it('说明里提到的版式，每种风格都有样式', () => {
    const free = guide({ mode: 'free', style: '', palette: '', chosen: false, chat: false })
    const classes = [...new Set([...free.matchAll(/class="([a-z ]+)"/g)].flatMap((m) => m[1]!.split(' ')))]
    assert.ok(classes.length > 12)
    for (const s of STYLES) for (const c of classes) assert.ok(styleCss(s.name).includes(`.${c}`), `${s.name} 缺少 .${c}`)
  })
})

describe('写作说明', () => {
  it('说明里的每个示例都符合格式', () => {
    const text = guide({ mode: 'feishu', style: '', palette: '', chosen: false, chat: false })
    const blocks = [...text.matchAll(/```html\n([\s\S]*?)```/g)].map((m) => m[1]!)
    assert.ok(blocks.length >= 5)
    for (const block of blocks) {
      const html = block.includes('<body>') ? block : `<title>x</title><body>${block}</body>`
      const { problems } = parseCloudDoc(readSource(html), 'Asia/Shanghai')
      assert.deepEqual(problems.filter((p) => !/chat-id|不会关联到人/.test(p.message)), [], block)
    }
  })
  it('占位内容都已替换；复制到对话里的版本不提命令行', () => {
    for (const mode of ['feishu', 'free'] as const) {
      for (const chat of [true, false]) {
        const text = guide({ mode, style: 'night', palette: '', chosen: true, chat })
        assert.ok(!text.includes('{{'))
        assert.equal(text.includes('aipage '), !chat)
      }
    }
  })
})
