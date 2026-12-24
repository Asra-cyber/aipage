import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { promisify } from 'node:util'
import { CLI_PACKAGE } from '../src/export.ts'
import { HOSTED, page, setup } from './helpers.ts'

describe('npm 包', () => {
  it('包名是 aipage-cli，命令是 aipage，只会发布到公开的 npm 源', async () => {
    const { stdout } = await promisify(execFile)('tar', ['-xzOf', CLI_PACKAGE, 'package/package.json'])
    const manifest = JSON.parse(stdout)
    assert.deepEqual([manifest.name, manifest.bin, manifest.license], ['aipage-cli', { aipage: 'dist/cli/index.js' }, 'MIT'])
    assert.equal(manifest.publishConfig.registry, 'https://registry.npmjs.org/')
    assert.equal(manifest.dependencies, undefined)
  })
})

describe('命令行', () => {
  let t: Awaited<ReturnType<typeof setup>>
  let id = ''
  const write = (name: string, content: string | Uint8Array) => {
    const file = join(t.home, name)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, content)
    return name
  }
  before(async () => void (t = await setup()))
  after(() => t.close())

  it('写作说明跟随网页上的选择，也可以指定', async () => {
    assert.match((await t.cli(['guide'])).stdout, /当前选择的模式是\*\*飞书文档\*\*[\s\S]*<callout/)
    await t.api('PUT', '/settings', { mode: 'free', style: 'ledger' })
    const [chosen, explicit] = await Promise.all([t.cli(['guide']), t.cli(['guide', 'feishu'])])
    assert.match(chosen.stdout, /自由排版[\s\S]*用户选定了「账册」风格/)
    assert.match(explicit.stdout, /^# 写飞书文档格式的 HTML/)
    const made = await t.cli(['new', 'made.html'])
    assert.match(readFileSync(made.json.file, 'utf8'), /content="free"[\s\S]*content="ledger"/)
    await t.api('PUT', '/settings', { mode: 'feishu', style: '' })
  })
  it('new 不会覆盖已有文件', async () => {
    write('keep.html', '原来的')
    const r = await t.cli(['new', 'keep.html', '--template', 'weekly'])
    assert.deepEqual([r.code, readFileSync(join(t.home, 'keep.html'), 'utf8')], [2, '原来的'])
    assert.equal((await t.cli(['new', 'keep.html', '--template', 'weekly', '--force'])).code, 0)
  })
  it('check 列出问题和行号，也检查引用的文件在不在', async () => {
    write('bad.html', page('\n<canvas></canvas>\n<img src="./no.png">'))
    const r = await t.cli(['check', 'bad.html'])
    assert.equal(r.code, 4)
    assert.deepEqual(r.json.problems.map((p: any) => [p.message, p.lines]), [['飞书文档没有 <canvas> 对应的内容', [2]], ['找不到文件：./no.png', [3]]])
    assert.equal((await t.cli(['check', '-'], page('<p>x</p>'))).json.ok, true)
  })
  it('push 连同图片一起保存，再次提交更新同一篇，只重传改过的文件', async () => {
    write('doc/图 1.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>')
    write('doc/a.html', page('<p>一</p><img src="./图 1.svg">'))
    const first = await t.cli(['push', 'doc/a.html'])
    assert.equal(first.code, 0, first.stderr)
    id = first.json.id
    assert.equal(first.json.web_url, `${t.base}/d/${id}/`)
    const before = t.store.assets(id)[0]!.file
    write('doc/图 1.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>')
    write('doc/a.html', page('<p>二</p><img src="./图 1.svg">'))
    assert.equal((await t.cli(['push', 'doc/a.html'])).json.id, id)
    assert.notEqual(t.store.assets(id)[0]!.file, before)
    assert.notEqual((await t.cli(['push', 'doc/a.html', '--new'])).json.id, id)
    assert.match((await t.cli(['get', id])).stdout, /<p>二<\/p>/)
  })
  it('没有登录时说明怎么登录；登录后 publish 返回飞书文档链接', async () => {
    const refused = await t.cli(['publish', id])
    assert.deepEqual([refused.code, refused.error.code], [3, 'FEISHU_LOGIN_REQUIRED'])
    assert.match(refused.error.hint!, /\/login/)
    assert.equal((await t.cli(['login', '--no-wait'])).json.verification_url, `${t.url}/login`)
    await t.login()
    assert.equal((await t.cli(['login'])).json.feishu.name, '示例用户')
    const done = await t.cli(['publish', 'doc/a.html'])
    assert.equal(done.code, 0, done.stderr)
    assert.equal(done.json.id, id)
    assert.match(done.json.cloud.url, /^https:\/\/example\.feishu\.cn\/docx\//)
    const cloud = done.json.cloud.url.split('/').pop()
    const text = () => t.mock.outline(cloud)[0]!.text.elements.map((e: any) => e.text_run.content).join('')
    t.mock.edit(cloud, (blocks) => (blocks.get(t.mock.outline(cloud)[0]!.block_id)!.text.elements = [{ text_run: { content: '飞书里改的' } }]))
    write('doc/a.html', page('<p>三</p>'))
    const conflict = await t.cli(['publish', 'doc/a.html'])
    assert.deepEqual([conflict.code, conflict.error.code, (conflict.error as any).conflicts.map((c: any) => [c.here, c.there])], [6, 'CLOUD_CHANGED', [['三', '飞书里改的']]])
    const dry = await t.cli(['publish', 'doc/a.html', '--use', 'here', '--dry-run'])
    assert.deepEqual([dry.code, dry.json.plan.edited, text()], [0, 1, '飞书里改的'])
    const used = await t.cli(['publish', 'doc/a.html', '--use', 'here'])
    assert.deepEqual([used.code, used.json.plan.edited, text()], [0, 1, '三'])
    assert.equal((await t.cli(['publish', 'doc/a.html', '--use', 'mine'])).code, 2)
  })
  it('有错误的文件不会转成飞书文档', async () => {
    const r = await t.cli(['publish', 'bad.html'])
    assert.deepEqual([r.code, r.error.code], [4, 'HAS_PROBLEMS'])
  })
  it('export 导出单个文件，list、open、delete', async () => {
    const out = await t.cli(['export', id, '-o', 'out/成品.html'])
    assert.ok(existsSync(out.json.file) && readFileSync(out.json.file, 'utf8').startsWith('<!DOCTYPE html>'))
    assert.equal((await t.cli(['list', '三'])).json.documents[0].id, id)
    assert.equal((await t.cli(['open', id, '--no-browser'])).json.url, `${t.base}/d/${id}/`)
    const refused = await t.cli(['delete', id])
    assert.deepEqual([refused.code, refused.error.hint], [2, `aipage delete ${id} --yes`])
    assert.equal((await t.cli(['delete', id, '--yes'])).json.deleted, true)
    assert.equal((await t.cli(['get', id])).code, 5)
  })
  it('参数错误和找不到命令', async () => {
    const [flag, command, file] = await Promise.all([t.cli(['list', '--nope']), t.cli(['convert']), t.cli(['push', 'nope.html'])])
    assert.deepEqual([flag.code, command.code, file.code], [2, 2, 2])
    assert.match((await t.cli([])).stdout, /第一次使用先运行 aipage guide/)
  })
})

describe('命令行连接别处的服务', () => {
  it('登录分两步时，提示的命令带着服务地址，登录后记住地址', async () => {
    const t = await setup({}, { BASE_URL: HOSTED })
    try {
      const { json: started } = await t.cli(['login', '--no-wait'])
      assert.match(started.device_code, /^[a-z0-9]{48}$/)
      const next = `aipage login --url ${t.url} --device-code ${started.device_code}`
      assert.equal(started.next, `确认后运行 ${next}`)
      const early = await t.cli(['login', '--no-wait', '--device-code', started.device_code])
      assert.deepEqual([early.code, early.error.hint], [3, next])
      await t.login()
      await t.request('/auth/device', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${started.user_code}` })
      assert.equal((await t.cli(next.split(' ').slice(1))).json.feishu.name, '示例用户')
      assert.equal(JSON.parse(readFileSync(join(t.home, 'config.json'), 'utf8')).url, t.url)
    } finally {
      t.close()
    }
  })
})
