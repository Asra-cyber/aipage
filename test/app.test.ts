import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { parseEnv, promisify } from 'node:util'
import { gunzipSync, inflateRawSync } from 'node:zlib'
import { createApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { DEFAULT_SCOPES } from '../src/feishu/app.ts'
import { FeishuHttp, RateLimiter } from '../src/feishu/http.ts'
import type { MockOptions } from './mock-feishu.ts'
import { HOSTED, LOCAL, page, setup } from './helpers.ts'

type T = Awaited<ReturnType<typeof setup>>
const using = async (run: (t: T) => Promise<void>, options: MockOptions = {}, env: Record<string, string> = {}) => {
  const t = await setup(options, env)
  try {
    await run(t)
  } finally {
    t.close()
  }
}
/** 等后台的确认流程结束 */
const settled = async (t: T) => {
  for (;;) {
    const status = await (await t.request('/auth/connect/status')).json() as { state: string; step?: string; error?: string }
    if (status.state !== 'waiting') return status
    await new Promise((r) => setTimeout(r, 20))
  }
}
const form = (fields: Record<string, string>) => ({ method: 'POST', body: new URLSearchParams(fields) })
/** 按目录读出压缩包里的文件 */
const unzip = (data: Buffer) => {
  const files = new Map<string, Buffer>()
  const count = data.readUInt16LE(data.length - 12)
  let at = data.readUInt32LE(data.length - 6)
  for (let i = 0; i < count; i++) {
    const [method, size, length, offset] = [data.readUInt16LE(at + 10), data.readUInt32LE(at + 20), data.readUInt16LE(at + 28), data.readUInt32LE(at + 42)]
    const start = offset + 30 + data.readUInt16LE(offset + 26)
    const body = data.subarray(start, start + size)
    files.set(data.toString('utf8', at + 46, at + 46 + length), method ? inflateRawSync(body) : body)
    at += 46 + length
  }
  return files
}
const FREE = '<title>自由</title><meta name="mode" content="free"><meta name="style" content="grid">'

describe('本机模式', () => {
  it('不登录就能写作，登录只用于转成飞书文档', () =>
    using(async (t) => {
      assert.match(await (await t.request('/')).text(), /登录飞书/)
      const { json: doc } = await t.api('POST', '/documents', { html: page('<p>内容</p>') })
      assert.match(await (await t.request(`/d/${doc.id}/`)).text(), /<p data-source-line="1">内容<\/p>/)
      assert.equal((await t.api('GET', '/me')).json.feishu, null)
      assert.equal((await t.login(`/d/${doc.id}/`)).headers.get('location'), `/d/${doc.id}/`)
      assert.ok(!t.jar.has('session'))
      assert.equal((await t.api('GET', '/me')).json.feishu.name, '示例用户')
      const user = t.store.user('ou_me')!
      assert.ok(!user.access_token.startsWith('u-') && !user.refresh_token.startsWith('r-'), '令牌加密保存')
      await t.request('/auth/logout', { method: 'POST' })
      assert.equal(t.store.user('ou_me'), undefined)
      assert.equal((await t.request(`/d/${doc.id}/`)).status, 200)
    }))
  it('拒绝其他网站发来的写请求，以及指向本机的陌生域名', () =>
    using(async (t) => {
      const body = JSON.stringify({ html: page('<p>x</p>') })
      assert.equal((await t.request('/api/v1/documents', { method: 'POST', body, headers: { origin: 'https://evil.example' } })).status, 403)
      assert.equal((await t.request('/api/v1/documents', { method: 'POST', body, headers: { origin: 'null' } })).status, 403)
      assert.equal((await t.request('/api/v1/documents', { headers: { host: 'evil.example:3780' } })).status, 403)
      assert.equal((await t.app.request(`${t.base}/auth/logout`, { method: 'POST', headers: { host: new URL(t.base).host } })).status, 403)
      assert.equal(t.store.docs('local').length, 0)
    }))
  it('用 127.0.0.1 打开时跳到登记过的地址', () =>
    using(async (t) => {
      const res = await t.app.request('http://127.0.0.1:3780/login?next=%2Fai', { headers: { host: '127.0.0.1:3780' } })
      assert.equal(res.headers.get('location'), `${LOCAL}/login?next=%2Fai`)
    }, {}, { BASE_URL: LOCAL }))
})

describe('部署给多人使用', () => {
  const env = { BASE_URL: HOSTED }
  it('必须登录，每个人只能看到自己的文档', () =>
    using(async (t) => {
      assert.equal((await t.request('/d/abc/')).headers.get('location'), '/login?next=%2Fd%2Fabc%2F')
      assert.equal((await t.api('GET', '/documents')).status, 401)
      await t.login()
      const { json: doc } = await t.api('POST', '/documents', { html: page('<p>我的</p>') })
      assert.equal(t.store.doc('on_me', doc.id)!.owner, 'on_me')
      t.store.updateDoc(doc.id, { title: '改名' })
      t.store.db.prepare(`UPDATE documents SET owner = 'on_else' WHERE id = ?`).run(doc.id)
      for (const [method, path] of [['GET', ''], ['GET', '/source'], ['GET', '/export'], ['PUT', ''], ['DELETE', ''], ['POST', '/publish']] as const) {
        assert.equal((await t.api(method, `/documents/${doc.id}${path}`, method === 'GET' ? undefined : { html: page('x') })).status, 404, `${method} ${path}`)
      }
      assert.equal((await t.request(`/d/${doc.id}/raw`)).status, 404)
    }, {}, env))
  it('请求过大时直接拒绝，不登录能访问的接口限制更严', () =>
    using(async (t) => {
      assert.equal((await t.api('POST', '/auth/device/token', { device_code: 'x'.repeat(100_000) })).status, 413)
      await t.login()
      const { json: doc } = await t.api('POST', '/documents', { html: page('x'.repeat(200_000)) })
      assert.ok(doc.id)
      assert.equal((await t.api('POST', '/check', { html: 'x'.repeat(33 * 1024 * 1024) })).error.code, 'TOO_LARGE')
      const deep = await t.api('POST', '/check', { html: page('<div>'.repeat(20_000)) })
      assert.deepEqual([deep.status, deep.error.message], [400, '内容嵌套得太深，无法处理'])
    }, {}, { BASE_URL: HOSTED }))
  it('授权地址不带 PKCE，飞书的新版换令牌接口不支持', () =>
    using(async (t) => {
      const url = new URL((await t.request('/auth/login')).headers.get('location')!)
      assert.deepEqual([...url.searchParams.keys()].sort(), ['client_id', 'redirect_uri', 'response_type', 'scope', 'state'])
    }, {}, { BASE_URL: HOSTED }))
  it('退出后会话立即失效；state 不匹配时拒绝登录', () =>
    using(async (t) => {
      await t.login()
      const session = t.jar.get('session')!
      await t.request('/auth/logout', { method: 'POST' })
      t.jar.set('session', session)
      assert.equal((await t.request('/')).status, 302)
      t.jar.clear()
      await t.request('/auth/login')
      assert.equal((await t.request('/auth/callback?code=x&state=forged')).status, 400)
      assert.ok(!t.jar.has('session'))
    }, {}, env))
  it('命令行登录要在浏览器里核对代码，代码只能用一次', () =>
    using(async (t) => {
      await t.login()
      const { json: device } = await t.api('POST', '/auth/device')
      const claim = () => t.api('POST', '/auth/device/token', { device_code: device.device_code })
      assert.equal((await claim()).status, 202)
      const target = new URL(device.verification_url)
      assert.ok((await (await t.request(target.pathname + target.search)).text()).includes(device.user_code))
      assert.match(await (await t.request('/auth/device', form({ code: device.user_code }))).text(), /已允许登录/)
      const { token } = (await claim()).json
      const me = await t.app.request(`${HOSTED}/api/v1/me`, { headers: { authorization: `Bearer ${token}` } })
      assert.equal(((await me.json()) as { feishu: { name: string } }).feishu.name, '示例用户')
      assert.equal((await claim()).status, 401)
    }, {}, env))
})

describe('连接飞书应用', () => {
  it('校验通过后加密保存，重启后仍然有效，之后不能再改', () =>
    using(async (t) => {
      const text = await (await t.request('/login?manual=1')).text()
      assert.ok(text.includes('name="app_secret"') && text.includes(`${LOCAL}/auth/callback`))
      const wrong = await t.request('/setup', form({ app_id: 'cli_test', app_secret: 'nope' }))
      assert.match(await wrong.text(), /没有接受这组 App ID 和 App Secret/)
      assert.equal((await t.request('/setup', form({ app_id: 'cli_test', app_secret: 'secret' }))).headers.get('location'), '/login')
      const file = join(t.config.dataDir, 'feishu-app.json')
      assert.ok(!readFileSync(file, 'utf8').includes('"secret"'))
      assert.equal(statSync(file).mode & 0o777, 0o600)
      assert.equal(loadConfig({ DATA_DIR: t.config.dataDir, FEISHU_APP_ID: 'cli_test' }).appSecret, 'secret')
      await t.request('/setup', form({ app_id: 'cli_other', app_secret: 'x' }))
      assert.equal(t.config.appId, 'cli_test')
    }, {}, { BASE_URL: LOCAL, FEISHU_APP_SECRET: '' }))
  it('能从外部访问的服务不开放网页配置', () =>
    using(async (t) => {
      const text = await (await t.request('/login?manual=1')).text()
      assert.ok(!text.includes('app_secret') && text.includes('~/.aipage/service connect'))
      assert.equal((await t.request('/auth/connect/open')).headers.get('location'), '/login')
      assert.equal((await t.request('/auth/connect/status')).status, 404)
      assert.equal(t.mock.registrations.length, 0)
      await t.request('/setup', form({ app_id: 'cli_test', app_secret: 'secret' }))
      assert.equal(t.config.appSecret, '')
    }, {}, { BASE_URL: HOSTED, FEISHU_APP_SECRET: '' }))
  it('只申请已开通的权限，并说明缺少什么；已经开通的大权限也认', async () => {
    const scopes = [...DEFAULT_SCOPES.filter((s) => !/^(docx|board|base|sheets):/.test(s)), 'docx:document', 'sheets:spreadsheet']
    await using(async (t) => {
      assert.match(await (await t.request('/login')).text(), /还没有开通这些权限：画板、多维表格。/)
      const asked = new URL((await t.request('/auth/login')).headers.get('location')!).searchParams.get('scope')!.split(' ')
      assert.deepEqual(asked.toSorted(), scopes.toSorted())
    }, { scopes }, { BASE_URL: HOSTED })
  })
  it('第一次登录直接去飞书创建应用，确认后就能授权', () =>
    using(async (t) => {
      assert.match(await (await t.request('/')).text(), /href="\/auth\/connect\/open\?step=app"[^>]*data-connect="\/auth\/login\?next=%2F"/)
      assert.match(await (await t.request('/auth/login?next=/ai')).text(), /id="waiting" data-next="\/auth\/login\?next=%2Fai"/)
      const url = new URL((await t.request('/auth/connect/open')).headers.get('location')!)
      assert.deepEqual([url.pathname, url.searchParams.get('name'), url.searchParams.get('clientID')], ['/page/launcher', 'aipage', null])
      const addons = JSON.parse(gunzipSync(Buffer.from(url.searchParams.get('addons')!, 'base64url')).toString())
      assert.deepEqual(addons, { preset: false, scopes: { user: DEFAULT_SCOPES } })
      // 重复点击用同一个链接，不会创建多个应用
      assert.equal((await t.request('/auth/connect/open')).headers.get('location'), url.href)
      assert.equal(t.mock.registrations.length, 1)
      assert.equal((await settled(t)).state, 'ready')
      assert.deepEqual([t.config.appId, t.config.appSecret], ['cli_test', 'secret'])
      // 一键创建的应用没有登记回调地址，点登录打开飞书的授权页
      assert.match(await (await t.request('/')).text(), /href="\/auth\/connect\/open\?step=login"/)
      assert.match(await (await t.request('/auth/login?next=/ai')).text(), /id="waiting" data-next="\/ai"/)
      await t.request('/auth/connect/open?step=login')
      assert.equal((await settled(t)).state, 'ready')
      assert.equal((await t.api('GET', '/me')).json.feishu.name, '示例用户')
      assert.doesNotMatch(await (await t.request('/')).text(), /data-connect/)
    }, { redirectReady: false }, { FEISHU_APP_ID: '', FEISHU_APP_SECRET: '' }))
  it('只申请一键创建的应用支持的细分权限', () => {
    // 飞书的确认页会把这些列为「不支持申请开通的权限」
    for (const scope of ['docx:document', 'sheets:spreadsheet', 'bitable:app', 'drive:drive', 'application:application:patch']) assert.ok(!DEFAULT_SCOPES.includes(scope), scope)
  })
  it('已经有 App ID 时更新原来的应用；取消后可以重新开始', () =>
    using(async (t) => {
      const url = new URL((await t.request('/auth/connect/open')).headers.get('location')!)
      assert.equal(url.searchParams.get('clientID'), 'cli_test')
      assert.deepEqual(await settled(t), { step: 'app', state: 'failed', error: '你在飞书里取消了操作' })
      assert.equal(t.config.appSecret, '')
      await t.request('/auth/connect/open')
      assert.equal(t.mock.registrations.length, 2)
      assert.equal((await settled(t)).state, 'failed')
    }, { confirm: 'no' }, { FEISHU_APP_SECRET: '' }))
  it('本机登记不了回调地址时，改为在飞书里确认登录', () =>
    using(async (t) => {
      assert.match(await (await t.request('/auth/login?next=/ai')).text(), /id="waiting" data-next="\/ai"/)
      assert.match((await t.request('/auth/connect/open?step=login')).headers.get('location')!, /\/page\/cli/)
      assert.equal((await settled(t)).state, 'ready')
      assert.equal((await t.api('GET', '/me')).json.feishu.name, '示例用户')
    }, { redirectReady: false }))
  it('部署脚本用的 connect 命令连接应用，说明用的是哪个应用', () =>
    using(async (t) => {
      const run = (command: string) =>
        promisify(execFile)(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../src/service.ts'), command], { env: { ...process.env, AIPAGE_HOME: join(t.home, 'installed'), AIPAGE_NO_BROWSER: '1' } })
      await run('init')
      const file = join(t.home, 'installed/server.env')
      const { openBase, accountsBase } = t.config
      appendFileSync(file, `FEISHU_OPEN_BASE=${openBase}\nFEISHU_ACCOUNTS_BASE=${accountsBase}\nFEISHU_INTERVAL_SCALE=0.01\n`)
      const { stdout } = await run('connect')
      assert.match(stdout, /将创建一个新的飞书应用[\s\S]*page\/launcher[\s\S]*已连接飞书应用 cli_test/)
      assert.doesNotMatch(stdout, /重定向 URL/)
      assert.equal(loadConfig(parseEnv(readFileSync(file, 'utf8'))).appSecret, 'secret')
      assert.match((await run('connect')).stdout, /飞书应用 cli_test 已经连接/)
    }, { redirectReady: false }))
  it('对外服务没有登记回调地址时，给出要添加的地址', async () => {
    await using(async (t) => assert.match(await (await t.request('/auth/login')).text(), /先登记回调地址/), { redirectReady: false }, { BASE_URL: HOSTED })
  })
  it('令牌过期自动刷新；刷新失败时要求重新登录', () =>
    using(async (t) => {
      await t.login()
      const { json: doc } = await t.api('POST', '/documents', { html: page('<p>x</p>') })
      assert.equal((await t.publish(doc.id)).json.cloud.state, 'ready')
      t.mock.revoke()
      const again = await t.publish(doc.id, { as_new: true })
      assert.match(again.json.cloud?.error ?? again.error.message, /登录/)
    }, { expiresIn: 1 }))
})

describe('示例文档', () => {
  const titles = async (t: T) => (await t.api('GET', '/documents')).json.documents.map((d: { title: string }) => d.title)
  it('第一次打开时放入两篇，图片齐全；删掉后不再出现', () =>
    using(async (t) => {
      // 首页和接口同时到达也只放一次
      const [home] = await Promise.all([t.request('/'), t.api('GET', '/me')])
      assert.match(await home.text(), /AI 写文档，一键转进飞书[\s\S]*离线地图诞生记/)
      const { documents } = (await t.api('GET', '/documents')).json
      assert.deepEqual(documents.map((d: { mode: string }) => d.mode), ['feishu', 'free'])
      for (const { id } of documents) {
        const { json } = await t.api('GET', `/documents/${id}`)
        assert.ok(json.ok && json.files.every((f: { hash: string | null }) => f.hash), json.title)
        await t.api('DELETE', `/documents/${id}`)
      }
      assert.deepEqual(await titles(t), [])
      const again = createApp(t.config, t.store)
      assert.doesNotMatch(await (await again.request(t.base, { headers: { host: new URL(t.base).host } })).text(), /离线地图诞生记/)
    }, {}, { SAMPLE_DOCS: 'on' }))
  it('已经有文档的用户升级后不会多出来；多人使用时每人各有一份', async () => {
    await using(async (t) => {
      const viewer = { owner: 'local' }
      t.store.insertDoc({ id: 'mine', owner: viewer.owner, source_key: '', html: page('<p>x</p>'), mode: 'feishu', style: '', title: '我的', excerpt: '', word_count: 1, created_at: 1, updated_at: 1 })
      assert.deepEqual(await titles(t), ['我的'])
    }, {}, { SAMPLE_DOCS: 'on' })
    await using(async (t) => {
      const before = Date.now()
      await t.login()
      const { documents } = (await t.api('GET', '/documents')).json
      assert.equal(documents.length, 2)
      // 创建时间是首次登录的时间
      for (const d of documents) assert.ok(Date.parse(d.created_at) >= before && Date.parse(d.created_at) <= Date.now(), d.created_at)
    }, {}, { SAMPLE_DOCS: 'on', BASE_URL: HOSTED })
  })
})

describe('文档', () => {
  it('保存、更新、筛选和删除，删除时清理文件', () =>
    using(async (t) => {
      const { json: a } = await t.api('POST', '/documents', { html: page('<p>苹果</p><img src="./x.png">', '<title>甲</title>'), key: 'k1' })
      assert.deepEqual(a.files, [{ ref: './x.png', hash: null }])
      await t.api('PUT', `/documents/${a.id}/files?ref=.%2Fx.png`, new Uint8Array([1, 2, 3]))
      const { json: b } = await t.api('POST', '/documents', { html: page('<p>梨</p><img src="./x.png">', '<title>乙</title>'), key: 'k1' })
      assert.equal(b.id, a.id, '相同来源更新同一篇')
      assert.ok(b.files[0].hash)
      await t.api('POST', '/documents', { html: page('<p>x</p>', FREE) })
      assert.deepEqual((await t.api('GET', '/documents?query=梨')).json.documents.map((d: any) => d.title), ['乙'])
      assert.deepEqual((await t.api('GET', '/documents?mode=free')).json.documents.map((d: any) => d.title), ['自由'])
      const dir = join(t.config.dataDir, 'assets', a.id)
      assert.equal(readdirSync(dir).length, 1)
      await t.api('PUT', `/documents/${a.id}`, { html: page('<p>没有图了</p>') })
      assert.equal(readdirSync(dir).length, 0, '不再引用的文件会清理')
      await t.api('DELETE', `/documents/${a.id}`)
      assert.ok(!existsSync(dir))
    }))
  it('在网页上编辑：只换改过的地方，别处改过时不覆盖', () =>
    using(async (t) => {
      const html = page('<h1>一</h1><p>旧</p><svg width="9"><rect/></svg>', '<title>旧</title><meta name="palette" content="iris">')
      const { json: doc } = await t.api('POST', '/documents', { html })
      const { json: open } = await t.api('GET', `/documents/${doc.id}/content`)
      const [title, ...content] = open.content.content
      assert.deepEqual([title.content[0].text, content.map((n: any) => n.type), open.languages[0]], ['旧', ['heading', 'paragraph', 'image'], '纯文本'])
      content[1].content[0].text = '新'
      const { json: saved } = await t.api('PUT', `/documents/${doc.id}/content`, { base: open.updated_at, title: '新标题', content })
      assert.deepEqual([saved.title, saved.toc.map((h: any) => h.text), saved.problems], ['新标题', ['一'], []])
      const source = (await t.api('GET', `/documents/${doc.id}/source`)).text
      assert.match(source, /<title>新标题<\/title><meta name="palette" content="iris">[\s\S]*<h1>一<\/h1>\n<p>新<\/p>\n?<svg width="9"><rect\/><\/svg>/)
      const stale = await t.api('PUT', `/documents/${doc.id}/content`, { base: open.updated_at, title: '晚了', content })
      assert.deepEqual([stale.status, stale.error.code], [409, 'CHANGED'])
      assert.equal((await t.api('PUT', `/documents/${doc.id}/content`, { base: open.updated_at, title: '覆盖', content, force: true })).json.title, '覆盖')
      assert.equal((await t.api('PUT', `/documents/${doc.id}/content`, { base: 'x', title: '', content })).status, 400)
      assert.equal((await t.api('PUT', `/documents/${doc.id}/content`, { base: open.updated_at })).status, 400)
    }))
  it('编辑时删掉的图片可以撤销回来，编辑结束后才清理文件', () =>
    using(async (t) => {
      const { json: doc } = await t.api('POST', '/documents', { html: page('<p>x</p><img src="./a.png">') })
      await t.api('PUT', `/documents/${doc.id}/files?ref=.%2Fa.png`, new Uint8Array([1, 2, 3]))
      const { json: open } = await t.api('GET', `/documents/${doc.id}/content`)
      const content = open.content.content.slice(1, 2)
      const dir = join(t.config.dataDir, 'assets', doc.id)
      const { json: saved } = await t.api('PUT', `/documents/${doc.id}/content`, { base: open.updated_at, title: '测试', content })
      assert.equal(readdirSync(dir).length, 1)
      await t.api('PUT', `/documents/${doc.id}/content`, { base: saved.updated_at, title: '测试', content, done: true })
      assert.equal(readdirSync(dir).length, 0)
    }))
  it('问题定位到编辑器里的第几段；插入的内容带着显示用的网页', () =>
    using(async (t) => {
      const { json: doc } = await t.api('POST', '/documents', { html: page('<p>a</p>\n<ul><li>b</li></ul>\n<callout emoji="💡"><hr></callout>') })
      const { json: open } = await t.api('GET', `/documents/${doc.id}/content`)
      assert.deepEqual(open.problems.map((p: any) => [p.message, p.at]), [['高亮块里不能放分割线', [2]]])
      await t.api('PUT', `/documents/${doc.id}/files?ref=.%2Fa.txt`, new Uint8Array([1]))
      const { json } = await t.api('POST', `/documents/${doc.id}/fragment`, { html: '<file src="./a.txt"></file>' })
      assert.equal(json.content[0].type, 'embed')
      assert.match(json.content[0].attrs.view, /class="file-card" href="\/d\/\w+\/assets\/\w+\.txt"/)
      assert.match((await t.api('POST', '/highlight', { text: 'const a = 1', language: 'JavaScript' })).json.html, /hljs-keyword/)
    }))
  it('编辑器用到的模块都能加载，页面只允许这一段内嵌脚本', () =>
    using(async (t) => {
      const { json: doc } = await t.api('POST', '/documents', { html: page('<p>x</p>') })
      const res = await t.request(`/d/${doc.id}/`)
      const map = (await res.text()).match(/<script type="importmap">(.*?)<\/script>/)![1]!
      assert.ok(res.headers.get('content-security-policy')!.includes(`'sha256-${createHash('sha256').update(map).digest('base64')}'`))
      const { imports } = JSON.parse(map) as { imports: Record<string, string> }
      const wanted = new Set<string>()
      for (const [name, path] of Object.entries(imports)) {
        const code = await (await t.request(path)).text()
        for (const [, dep] of code.matchAll(/^(?:import|export)[^'"]*from\s*['"]([^'"]+)['"]/gm)) wanted.add(dep!)
        assert.ok(code.length > 1000, name)
      }
      for (const file of readdirSync(join(import.meta.dirname, '../public')).filter((f) => f.startsWith('editor') && f.endsWith('.js'))) {
        for (const [, dep] of readFileSync(join(import.meta.dirname, '../public', file), 'utf8').matchAll(/from '([^'.][^']*)'/g)) wanted.add(dep!)
      }
      assert.deepEqual([...wanted].filter((name) => !imports[name]), [], '都在 importmap 里')
      assert.equal((await t.request('/static/lib/fs.js')).status, 404)
    }))
  it('附件以下载方式提供，不能以本站身份执行脚本', () =>
    using(async (t) => {
      const { json: doc } = await t.api('POST', '/documents', { html: page('<file src="./x.html"></file>') })
      const { json } = await t.api('PUT', `/documents/${doc.id}/files?ref=.%2Fx.html`, new TextEncoder().encode('<script>1</script>'))
      const res = await t.request(`/d/${doc.id}/assets/${json.file}`)
      assert.equal(res.headers.get('content-disposition'), 'attachment')
      assert.match(res.headers.get('content-security-policy')!, /sandbox/)
      assert.equal((await t.api('PUT', `/documents/${doc.id}/files?ref=https://a.com/x`, new Uint8Array([1]))).status, 400)
      assert.equal((await t.request(`/d/${doc.id}/assets/..%2F..%2Flibrary.db`)).status, 404)
    }))
  it('导出的文件不依赖本服务', () =>
    using(async (t) => {
      const html = page('<h1>一</h1><h1>二</h1><p><latex>x</latex></p><img src="./x.svg"><whiteboard>graph LR</whiteboard>')
      const { json: doc } = await t.api('POST', '/documents', { html })
      await t.api('PUT', `/documents/${doc.id}/files?ref=.%2Fx.svg`, new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>'))
      const { text, headers } = await t.api('GET', `/documents/${doc.id}/export`)
      assert.match(headers.get('content-disposition')!, /%E6%B5%8B%E8%AF%95\.html/)
      assert.ok(text.includes('data:image/svg+xml;base64,') && text.includes('data:font/woff2;base64,') && text.includes('mermaid'))
      const outside = text.replace(/<script>[\s\S]*?<\/script>|<style>[\s\S]*?<\/style>/g, '')
      assert.ok(!/(?:src|href)="(?!data:|#)/.test(outside), '没有引用外部文件')
      assert.ok(!/url\((?!data:|"data:)/.test(text.match(/<style>[\s\S]*?<\/style>/)![0]))
    }))
})

describe('下载 Markdown', () => {
  it('只有文字时是 .md；有图片和附件时一起打包', () =>
    using(async (t) => {
      const { json: text } = await t.api('POST', '/documents', { html: page('<p>正文</p>', '<title>周报/一</title>') })
      const plain = await t.api('GET', `/documents/${text.id}/export?format=md`)
      assert.equal(plain.text, '# 周报/一\n\n正文\n')
      assert.match(decodeURIComponent(plain.headers.get('content-disposition')!), /周报_一\.md/)
      const { json: doc } = await t.api('POST', '/documents', { html: page('<img src="./a/图.png"><img src="./b/图.png"><file src="./b/图.png" name="原图"></file><img src="./没有.png">') })
      for (const [ref, byte] of [['./a/图.png', 1], ['./b/图.png', 2]] as const) await t.api('PUT', `/documents/${doc.id}/files?ref=${encodeURIComponent(ref)}`, new Uint8Array([byte]))
      const res = await t.request(`/api/v1/documents/${doc.id}/export?format=md`)
      assert.equal(res.headers.get('content-type'), 'application/zip')
      const files = unzip(Buffer.from(await res.arrayBuffer()))
      assert.deepEqual([...files.keys()], ['测试.md', 'images/图.png', 'files/图.png'])
      assert.equal(files.get('测试.md')!.toString(), '# 测试\n\n![](images/图.png)\n\n![](files/图.png)\n\n[原图](files/图.png)\n\n（图片没有上传：没有.png）\n')
      assert.deepEqual([...files.get('images/图.png')!], [1])
      assert.equal((await t.api('GET', `/documents/${doc.id}/export?format=pdf`)).status, 400)
    }))
  it('自由排版也能下载', () =>
    using(async (t) => {
      const { json: doc } = await t.api('POST', '/documents', { html: page('<header><h1>自由</h1></header><section><h2>小节</h2><p>文字</p></section>', FREE) })
      assert.match((await t.api('GET', `/documents/${doc.id}/export?format=md`)).text, /^# 自由\n\n## 小节\n\n文字\n$/)
    }))
})

describe('自由排版', () => {
  it('放在没有本站身份的沙盒里显示', () =>
    using(async (t) => {
      const { json: doc } = await t.api('POST', '/documents', { html: page('<h1>x</h1><script>fetch("/api/v1/documents")</script>', FREE) })
      const raw = await t.request(`/d/${doc.id}/raw`)
      const csp = raw.headers.get('content-security-policy')!
      assert.ok(csp.startsWith('sandbox') && !csp.includes('allow-same-origin'))
      const shell = await (await t.request(`/d/${doc.id}/`)).text()
      assert.match(shell, /<iframe class="free-frame"[^>]*sandbox="(?![^"]*allow-same-origin)/)
      assert.ok(!shell.includes('fetch('))
    }))
  it('预设在作者样式之前，本地文件写进网页，源码保持不变', () =>
    using(async (t) => {
      const html = page('<div style="background:url(./bg.png)"><img src="./bg.png"></div>', `${FREE}<style>.a{background:url("./bg.png")} h1{color:red}</style>`)
      const { json: doc } = await t.api('POST', '/documents', { html })
      await t.api('PUT', `/documents/${doc.id}/files?ref=.%2Fbg.png`, new Uint8Array([1, 2, 3]))
      const { text } = await t.api('GET', `/documents/${doc.id}/export`)
      assert.equal(text.match(/data:image\/png;base64,AQID/g)!.length, 3)
      assert.ok(text.indexOf('--measure') > 0 && text.indexOf('--measure') < text.indexOf('h1{color:red}'))
      assert.ok(!text.includes('scrollTo') && !text.includes('data-edit'), '预览和编辑用的东西不会写进导出文件')
      assert.equal((await t.api('GET', `/documents/${doc.id}/source`)).text, html)
    }))
  it('在网页上改文字：编号加在显示的网页里，保存时只换源码里的那几个字', () =>
    using(async (t) => {
      const html = page('<h1>自由</h1><div><svg></svg> 带图标 <b>x</b></div><ul>\n  <li id="a" class="c">甲</li>\n</ul><script>1</script>', FREE)
      const { json: doc } = await t.api('POST', '/documents', { html })
      const shown = await (await t.request(`/d/${doc.id}/raw?edit=1`)).text()
      assert.ok(shown.indexOf('free-edit.js') > 0 && shown.indexOf('free-edit.js') < shown.indexOf('<script>1'))
      assert.match(shown, /<h1 data-edit="0">自由<\/h1><div><svg><\/svg><edit-text data-edit="1"> 带图标 <b>x<\/b><\/edit-text><\/div>/)
      assert.doesNotMatch(await (await t.request(`/d/${doc.id}/raw`)).text(), /data-edit|free-edit/)
      const { json: open } = await t.api('GET', `/documents/${doc.id}/content`)
      assert.equal(open.html, html)
      const save = (changes: object, base = open.updated_at) => t.api('PUT', `/documents/${doc.id}/content`, { base, html, changes })
      const { json: saved } = await save({ 0: ['更自由'], 1: [' 换了'], 2: ['甲', '乙'] })
      assert.equal(saved.title, '更自由', '标题跟着大标题变')
      assert.equal((await t.api('GET', `/documents/${doc.id}/source`)).text, html.replaceAll('自由<', '更自由<').replace('带图标 <b>x</b>', '换了').replace('甲</li>', '甲</li>\n  <li class="c">乙</li>'))
      // 每次都从打开时的源码开始改，不会改两遍
      const { json: again } = await save({ 2: [] }, saved.updated_at)
      assert.equal((await t.api('GET', `/documents/${doc.id}/source`)).text, html.replace('<li id="a" class="c">甲</li>', ''))
      assert.equal((await save({ 9: ['x'] }, again.updated_at)).status, 400)
      assert.equal((await save({ 0: ['x', 'y'] }, again.updated_at)).status, 400)
    }))
  it('检查只指出会影响打开效果的问题', () =>
    using(async (t) => {
      const check = async (body: string, head: string) => (await t.api('POST', '/check', { html: page(body, head) })).json
      assert.deepEqual((await check('<canvas></canvas><script>1</script>', FREE)).problems, [])
      assert.match((await check('x', '<title>a</title><meta name="mode" content="free"><meta name="style" content="nope">')).problems[0].message, /没有风格「nope」/)
      assert.match((await check('<script src="https://cdn.example.com/x.js"></script>', FREE)).problems[0].message, /依赖外部资源 cdn\.example\.com/)
    }))
})

describe('接口限流', () => {
  it('同类接口之间保持间隔，遇到限流和服务错误会重试，其他错误直接报告', async () => {
    const times: number[] = []
    const replies = [{ code: 99991400 }, { code: 0, data: 1 }, { code: 0, data: 2 }, { code: 1770001, msg: '参数错误' }]
    const original = globalThis.fetch
    globalThis.fetch = (async () => {
      times.push(performance.now())
      return Response.json(replies.shift())
    }) as typeof fetch
    try {
      const http = new FeishuHttp('https://x', new RateLimiter(0.2), async () => 't')
      assert.equal(await http.json('GET', '/open-apis/docx/v1/a'), 1)
      assert.equal(await http.json('GET', '/open-apis/docx/v1/b'), 2)
      await assert.rejects(http.json('GET', '/open-apis/docx/v1/c'), /参数错误/)
      assert.equal(times.length, 4)
      assert.ok(times[2]! - times[1]! >= 65, `间隔 ${times[2]! - times[1]!}`)
    } finally {
      globalThis.fetch = original
    }
  })
})

describe('目录', () => {
  it('按层级嵌套，有下级的可以展开；收起后刷新仍然收起', () => using(async (t) => {
    const { json: doc } = await t.api('POST', '/documents', { html: page('<h1 id="a">一</h1><h2 id="b">一之一</h2><h3 id="c">细节</h3><h1 id="d">二 &lt;b&gt;</h1>') })
    const nav = async () => (await (await t.request(`/d/${doc.id}/`)).text()).match(/<nav class="toc[\s\S]*?<\/nav>/)![0]
    const open = await nav()
    assert.match(open, /^<nav class="toc" /)
    assert.match(open, /<li class="toc-1"><button[^>]*class="toc-fold"[^>]*><\/button><a href="#a" title="一">一<\/a><ul><li class="toc-2"><button[^>]*><\/button><a href="#b"[^>]*>一之一<\/a><ul><li class="toc-3"><a href="#c"/)
    assert.match(open, /<\/ul><\/li><li class="toc-1"><a href="#d" title="二 &lt;b&gt;">/)
    t.jar.set('toc', 'closed')
    assert.match(await nav(), /^<nav class="toc is-mini"/)
  }))
})
