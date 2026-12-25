import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, it } from 'node:test'
import { promisify } from 'node:util'
import { loadConfig } from '../src/config.ts'
import { Store } from '../src/db.ts'
import { HOSTED, page, setup } from './helpers.ts'
import { type MockOptions, USERS } from './mock-feishu.ts'

type T = Awaited<ReturnType<typeof setup>>
type Browser = ReturnType<T['browser']>
const hosted = async (run: (t: T) => Promise<void>, options: MockOptions = {}, env: Record<string, string> = {}) => {
  const t = await setup(options, { BASE_URL: HOSTED, ...env })
  try {
    await run(t)
  } finally {
    t.close()
  }
}
/** 作者、同事李四、没有登录的访客 */
const people = async (t: T) => {
  const [owner, li, guest] = [t.browser(), t.browser(), t.browser()]
  await owner.login('/', USERS.me)
  await li.login('/', USERS.li)
  return { owner, li, guest }
}
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>')

/** 每个入口需要的权限。新加的接口没有写进来时，下面的测试会失败 */
type Need = 'guest' | 'reader' | 'editor' | 'owner'
const ENTRANCES: [need: Need, route: string, call: (b: Browser, id: string, file: string, comment: string) => Promise<{ status: number; error?: { code: string } }>][] = [
  ['guest', 'GET /d/:id/', (b, id) => b.request(`/d/${id}/`)],
  ['guest', 'GET /d/:id/details', (b, id) => b.request(`/d/${id}/details`)],
  ['guest', 'GET /d/:id/raw', (b, id) => b.request(`/d/${id}/raw`)],
  ['guest', 'GET /d/:id/assets/:file{[\\w-]+\\.\\w+}', (b, id, file) => b.request(`/d/${id}/assets/${file}`)],
  ['guest', 'GET /api/v1/documents/:id/export', (b, id) => b.api('GET', `/documents/${id}/export?format=md`)],
  // 评论要登录。下面用到的那条评论是作者写的，别人只能回复
  ['reader', 'GET /api/v1/documents/:id/comments', (b, id) => b.api('GET', `/documents/${id}/comments`)],
  ['reader', 'POST /api/v1/documents/:id/comments', (b, id) => b.api('POST', `/documents/${id}/comments`, { text: '意见' })],
  ['reader', 'POST /api/v1/comments/:id/replies', (b, _id, _file, comment) => b.api('POST', `/comments/${comment}/replies`, { text: '同意' })],
  ['owner', 'PUT /api/v1/comments/:id', (b, _id, _file, comment) => b.api('PUT', `/comments/${comment}`, { text: '换个说法' })],
  ['owner', 'PUT /api/v1/comments/:id', (b, _id, _file, comment) => b.api('PUT', `/comments/${comment}`, { closed: true })],
  ['owner', 'DELETE /api/v1/comments/:id', (b, _id, _file, comment) => b.api('DELETE', `/comments/${comment}`)],
  ['owner', 'GET /api/v1/documents/:id/comments', (b, id) => b.api('GET', `/documents/${id}/comments?agent=1`)],
  ['owner', 'POST /api/v1/documents/:id/comments/submit', (b, id) => b.api('POST', `/documents/${id}/comments/submit`)],
  ['owner', 'POST /api/v1/documents/:id/comments/finish', (b, id) => b.api('POST', `/documents/${id}/comments/finish`)],
  ['owner', 'POST /api/v1/documents/:id/comments/pull', (b, id) => b.api('POST', `/documents/${id}/comments/pull`)],
  ['editor', 'GET /d/:id/raw', (b, id) => b.request(`/d/${id}/raw?edit=1`)],
  ['editor', 'GET /api/v1/documents/:id', (b, id) => b.api('GET', `/documents/${id}`)],
  ['editor', 'GET /api/v1/documents/:id/source', (b, id) => b.api('GET', `/documents/${id}/source`)],
  ['editor', 'GET /api/v1/documents/:id/content', (b, id) => b.api('GET', `/documents/${id}/content`)],
  ['editor', 'PUT /api/v1/documents/:id/content', (b, id) => b.api('PUT', `/documents/${id}/content`, { base: '2026-01-01', force: true, title: '改', content: [{ type: 'image', attrs: { src: './a.svg' } }] })],
  ['editor', 'PUT /api/v1/documents/:id', (b, id) => b.api('PUT', `/documents/${id}`, { html: page('<p>改</p><img src="./a.svg">') })],
  ['editor', 'PUT /api/v1/documents/:id/palette', (b, id) => b.api('PUT', `/documents/${id}/palette`, { palette: 'iris' })],
  ['editor', 'POST /api/v1/documents/:id/fragment', (b, id) => b.api('POST', `/documents/${id}/fragment`, { html: '<p>x</p>' })],
  ['editor', 'PUT /api/v1/documents/:id/files', (b, id) => b.api('PUT', `/documents/${id}/files?ref=.%2Fb.svg`, SVG)],
  ['owner', 'GET /d/:id/raw', async (b, id) => {
    const latest = (await b.request(`/d/${id}/history`).then((r) => r.text())).match(/data-revision="(\d+)"/)?.[1] ?? '1'
    return b.request(`/d/${id}/raw?revision=${latest}`)
  }],
  ['owner', 'GET /d/:id/history', (b, id) => b.request(`/d/${id}/history`)],
  ['owner', 'GET /d/:id/history/:revision', async (b, id) => {
    const latest = (await b.request(`/d/${id}/history`).then((r) => r.text())).match(/data-revision="(\d+)"/)?.[1] ?? '1'
    return b.request(`/d/${id}/history/${latest}`)
  }],
  ['owner', 'GET /d/:id/visits', (b, id) => b.request(`/d/${id}/visits`)],
  ['owner', 'PUT /api/v1/documents/:id/share', (b, id) => b.api('PUT', `/documents/${id}/share`, { share: 'private' })],
  ['owner', 'POST /api/v1/documents/:id/restore', async (b, id) => {
    const latest = (await b.request(`/d/${id}/history`).then((r) => r.text())).match(/data-revision="(\d+)"/)?.[1] ?? '1'
    return b.api('POST', `/documents/${id}/restore`, { revision: Number(latest) })
  }],
  ['owner', 'POST /api/v1/documents/:id/mode', (b, id) => b.api('POST', `/documents/${id}/mode`, { mode: 'feishu' })],
  ['owner', 'POST /api/v1/documents/:id/publish', (b, id) => b.api('POST', `/documents/${id}/publish`, {})],
  ['owner', 'DELETE /api/v1/documents/:id', (b, id) => b.api('DELETE', `/documents/${id}`)],
]
const RANK = ['none', 'guest', 'reader', 'editor', 'owner']

describe('谁能打开文档', () => {
  it('每个入口、每种身份、每档范围都符合预期', () =>
    hosted(async (t) => {
      const { owner, li, guest } = await people(t)
      const cases: [share: string, edit: boolean, li: string, guest: string][] = [
        ['private', false, 'none', 'none'], ['members', false, 'reader', 'none'], ['members', true, 'editor', 'none'], ['public', false, 'reader', 'guest'], ['public', true, 'editor', 'guest'],
      ]
      for (const [share, can_edit, liRole, guestRole] of cases) {
        for (const [who, browser, role] of [['作者', owner, 'owner'], ['李四', li, liRole], ['访客', guest, guestRole]] as const) {
          for (const [need, route, call] of ENTRANCES) {
            const { json: doc } = await owner.api('POST', '/documents', { html: page('<p>内容</p><img src="./a.svg">') })
            const { json: file } = await owner.api('PUT', `/documents/${doc.id}/files?ref=.%2Fa.svg`, SVG)
            assert.equal((await owner.api('PUT', `/documents/${doc.id}/share`, { share, can_edit })).status, 200)
            const { json: comment } = await owner.api('POST', `/documents/${doc.id}/comments`, { text: '作者写的' })
            const result = await call(browser, doc.id, file.file, comment.id)
            // 通过了权限检查，只是还没有转成飞书文档
            const status = result.error?.code === 'NOT_PUBLISHED' ? 200 : result.status
            const allowed = RANK.indexOf(role) >= RANK.indexOf(need)
            assert.equal(status, allowed ? 200 : status, `${share}${can_edit ? '+编辑' : ''} ${who} ${route}`)
            if (!allowed) assert.ok([302, 401, 403, 404].includes(status), `${share}${can_edit ? '+编辑' : ''} ${who} 不应该能 ${need} ${route}，却返回 ${status}`)
          }
        }
      }
    }))

  it('所有按 id 打开文档的接口都在上面检查过', () =>
    hosted(async (t) => {
      const covered = new Set([...ENTRANCES.map(([, route]) => route), 'GET /d/:id', 'PUT /api/v1/documents/:id/style'])
      const all = t.app.routes.filter((r) => r.method !== 'ALL' && r.path.includes('/:id')).map((r) => `${r.method} ${r.path}`)
      assert.deepEqual([...new Set(all)].filter((route) => !covered.has(route)), [])
    }))

  it('没有权限和不存在看起来一样；没有登录时先去登录', () =>
    hosted(async (t) => {
      const { owner, li, guest } = await people(t)
      const { json: doc } = await owner.api('POST', '/documents', { html: page('<p>x</p>') })
      const [denied, missing] = await Promise.all([li.request(`/d/${doc.id}/`), li.request('/d/abcdefghjkmn/')])
      assert.deepEqual([denied.status, missing.status, await denied.text()], [404, 404, await missing.text()])
      assert.equal((await guest.request(`/d/${doc.id}/`)).headers.get('location'), `/login?next=${encodeURIComponent(`/d/${doc.id}/`)}`)
      assert.equal((await guest.request('/d/abcdefghjkmn/')).headers.get('location'), '/login?next=%2Fd%2Fabcdefghjkmn%2F')
      // 分享出去之后，访客也只能打开这一篇
      await owner.api('PUT', `/documents/${doc.id}/share`, { share: 'public' })
      assert.equal((await guest.request(`/d/${doc.id}/`)).status, 200)
      for (const path of ['/', '/templates', '/ai']) assert.equal((await guest.request(path)).status, 302, path)
      for (const path of ['/documents', '/me', '/guide']) assert.equal((await guest.api('GET', path)).status, 401, path)
      assert.equal((await guest.request(`/d/${doc.id}/`)).headers.get('x-robots-tag'), 'noindex')
    }))

  it('收回分享后立即失效，编辑权限一起收回；改分享不算修改内容', () =>
    hosted(async (t) => {
      const { owner, li } = await people(t)
      const { json: doc } = await owner.api('POST', '/documents', { html: page('<p>x</p>') })
      const { json: shared } = await owner.api('PUT', `/documents/${doc.id}/share`, { share: 'members', can_edit: true })
      assert.deepEqual([shared.share, shared.can_edit, shared.updated_at], ['members', true, doc.updated_at])
      assert.equal((await li.request(`/d/${doc.id}/`)).status, 200)
      assert.equal((await owner.api('PUT', `/documents/${doc.id}/share`, { share: 'private', can_edit: true })).json.can_edit, false)
      assert.equal((await li.request(`/d/${doc.id}/`)).status, 404)
      assert.equal((await owner.api('PUT', `/documents/${doc.id}/share`, { share: 'members' })).json.can_edit, false)
      assert.equal((await owner.api('PUT', `/documents/${doc.id}/share`, { share: 'everyone' })).status, 400)
    }))

  it('管理员可以限制范围，已经分享出去的也按限制来', () =>
    hosted(async (t) => {
      const { owner, li, guest } = await people(t)
      const { json: doc } = await owner.api('POST', '/documents', { html: page('<p>x</p>') })
      await owner.api('PUT', `/documents/${doc.id}/share`, { share: 'public' })
      t.config.shareLimit = 'members'
      assert.deepEqual([(await guest.request(`/d/${doc.id}/`)).status, (await li.request(`/d/${doc.id}/`)).status], [302, 200])
      assert.equal((await owner.api('PUT', `/documents/${doc.id}/share`, { share: 'public' })).status, 403)
      assert.match(await (await owner.request(`/d/${doc.id}/`)).text(), /value="public"[^>]* disabled>[\s\S]*?管理员没有开放/)
      assert.throws(() => loadConfig({ DATA_DIR: join(t.home, 'x'), SHARE_LIMIT: 'all' }), /SHARE_LIMIT 不能是「all」/)
    }))

  it('已经离职的人，登录还没过期也看不到别人的文档', () =>
    hosted(async (t) => {
      const { owner, li } = await people(t)
      const { json: doc } = await owner.api('POST', '/documents', { html: page('<p>x</p>') })
      const { json: open } = await owner.api('POST', '/documents', { html: page('<p>公开</p>') })
      await owner.api('PUT', `/documents/${doc.id}/share`, { share: 'members', can_edit: true })
      await owner.api('PUT', `/documents/${open.id}/share`, { share: 'public', can_edit: true })
      assert.equal((await li.api('GET', `/documents/${doc.id}`)).status, 200)
      t.mock.dismiss(USERS.li)
      assert.equal((await li.api('GET', `/documents/${doc.id}`)).status, 401)
      const refused = await li.request(`/d/${doc.id}/`)
      assert.equal(refused.status, 400)
      assert.match(await refused.text(), /请重新登录飞书，确认你仍然可以使用这个服务/)
      // 公开的文档和其他人一样只能看
      assert.equal((await li.request(`/d/${open.id}/`)).status, 200)
      assert.equal((await li.api('GET', `/documents/${open.id}`)).status, 403)
    }, { expiresIn: 1 }))

  it('命令行可以分享给登录的人，但不能公开到互联网', () =>
    hosted(async (t) => {
      await t.login('/', USERS.me)
      const { json: doc } = await t.api('POST', '/documents', { html: page('<p>x</p>') })
      const { json: device } = await t.api('POST', '/auth/device')
      await t.request('/auth/device', { method: 'POST', body: new URLSearchParams({ code: device.user_code }) })
      const { token } = (await t.api('POST', '/auth/device/token', { device_code: device.device_code })).json
      const cli = (share: string, headers = {}) => t.browser().api('PUT', `/documents/${doc.id}/share`, { share }, { headers: { authorization: `Bearer ${token}`, ...headers } })
      assert.equal((await cli('members')).json.share, 'members')
      const refused = await cli('public')
      assert.deepEqual([refused.status, refused.error.code], [403, 'NEEDS_PERSON'])
      assert.equal(t.store.docById(doc.id)!.share, 'members')
    }))

  it('能编辑的人不能换写作方式；看不到作者转成的飞书文档', () =>
    hosted(async (t) => {
      const { owner, li } = await people(t)
      const { json: doc } = await owner.api('POST', '/documents', { html: page('<p>x</p>') })
      await owner.api('PUT', `/documents/${doc.id}/share`, { share: 'members', can_edit: true })
      t.store.updateDoc(doc.id, { cloud_state: 'ready', cloud_url: 'https://x.feishu.cn/docx/secret' })
      const { json } = await li.api('GET', `/documents/${doc.id}`)
      assert.deepEqual([json.role, json.cloud], ['editor', { state: 'none' }])
      const shown = await (await li.request(`/d/${doc.id}/`)).text()
      assert.ok(!shown.includes('docx/secret') && !shown.includes('data-share-open') && !shown.includes('data-panel="history"') && shown.includes('id="view-switch"'))
      assert.equal((await li.api('PUT', `/documents/${doc.id}`, { html: page('<h1>x</h1>', '<title>x</title><meta name="mode" content="free">') })).status, 403)
      // 编辑自由排版时会提交打开时的源码，也不能借它切换
      const { json: free } = await owner.api('POST', '/documents', { html: page('<h1>x</h1>', '<title>x</title><meta name="mode" content="free">') })
      await owner.api('PUT', `/documents/${free.id}/share`, { share: 'members', can_edit: true })
      const save = (html: string, base: string) => li.api('PUT', `/documents/${free.id}/content`, { base, html, changes: { 0: ['改过'] } })
      assert.equal((await save(page('<h1>x</h1>'), free.updated_at)).status, 403)
      assert.equal((await save(page('<h1>x</h1>', '<title>x</title><meta name="mode" content="free">'), free.updated_at)).json.title, '改过')
    }))
})

describe('分享出去的文档，大家一起评论', () => {
  const start = async (t: T, share = 'members', can_edit = false) => {
    const all = await people(t)
    const { json: doc } = await all.owner.api('POST', '/documents', { html: page('<p>收入增长四成</p>\n<p>第二段</p>') })
    await all.owner.api('PUT', `/documents/${doc.id}/share`, { share, can_edit })
    const add = async (b: Browser, text: string, quote?: string): Promise<string> => (await b.api('POST', `/documents/${doc.id}/comments`, { text, ...(quote ? { pick: { quote, line: 1, endLine: 1, nth: 0, total: 1, block: false } } : {}) })).json.id
    const list = async (b: Browser) => (await b.api('GET', `/documents/${doc.id}/comments`)).json.comments
    return { ...all, id: doc.id as string, add, list }
  }

  it('互相看得到是谁写的；自己的能改能删，作者能处理所有的', () =>
    hosted(async (t) => {
      const { owner, li, add, list } = await start(t)
      const [mine, his] = [await add(owner, '作者的意见'), await add(li, '李四的意见', '收入增长四成')]
      const can = async (b: Browser) => Object.fromEntries((await list(b)).map((c: any) => [c.notes[0].name, Object.keys(c.can).filter((k) => c.can[k]).join()]))
      assert.deepEqual(await can(li), { 示例用户: 'reply', 李四: 'edit,reply,manage' })
      assert.deepEqual(await can(owner), { 示例用户: 'edit,reply,manage', 李四: 'reply,manage' })
      assert.doesNotMatch(JSON.stringify(await list(owner)), /"by"|on_li/, '不带用户 ID')

      // 作者也不能替别人改话
      assert.equal((await owner.api('PUT', `/comments/${his}`, { text: '冒充' })).status, 403)
      assert.equal((await li.api('PUT', `/comments/${his}`, { text: '李四改过的意见' })).status, 200)
      await owner.api('POST', `/comments/${his}/replies`, { text: '收到' })
      assert.deepEqual((await list(li)).find((c: any) => c.id === his).notes.map((n: any) => [n.name, n.text]), [['李四', '李四改过的意见'], ['示例用户', '收到']])
      // 后面有人回复了，就不能再改前面那句
      assert.equal((await li.api('PUT', `/comments/${his}`, { text: '再改' })).status, 403)
      assert.equal((await li.api('DELETE', `/comments/${his}`)).status, 200)
      assert.equal((await owner.api('DELETE', `/comments/${await add(li, '又一条')}`)).status, 200)
      assert.deepEqual((await list(li)).map((c: any) => c.id), [mine])
    }))

  it('只有作者能把评论交给 AI；作者还没看到的先不交', () =>
    hosted(async (t) => {
      const { owner, li, id, add, list } = await start(t, 'members', true)
      const first = await add(li, '数字不对', '收入增长四成')
      const seen = (await list(owner))[0].notes[0].at
      await new Promise((r) => setTimeout(r, 5))
      const late = await add(li, '作者没看到的一条')
      const own = await add(owner, '自己写的')
      // 能编辑的人也不能交，也不能冒充 AI 回复
      assert.equal((await li.api('POST', `/documents/${id}/comments/submit`)).status, 403)
      assert.equal((await owner.api('POST', `/documents/${id}/comments/submit`, { seen })).json.submitted, 2)
      const { json: device } = await li.api('POST', '/auth/device')
      await li.request('/auth/device', { method: 'POST', body: new URLSearchParams({ code: device.user_code }) })
      const { token } = (await li.api('POST', '/auth/device/token', { device_code: device.device_code })).json
      const asAi = await t.browser().api('POST', `/comments/${first}/replies`, { text: '假装改好了' }, { headers: { authorization: `Bearer ${token}` } })
      assert.deepEqual([asAi.status, asAi.error.code], [403, 'FORBIDDEN'])

      const { json: tasks } = await owner.api('GET', `/documents/${id}/comments?agent=1`)
      assert.deepEqual(tasks.comments.map((c: any) => [c.id, c.notes[0].name]).toSorted(), [[first, '李四'], [own, undefined]].toSorted())
      assert.equal(tasks.drafts, 1)
      // 交给 AI 之后别人再补充，会把它撤回来，所以要等 AI 改完
      assert.equal((await li.api('POST', `/comments/${own}/replies`, { text: '补充' })).status, 403)
      assert.equal((await list(li)).find((c: any) => c.id === late).state, 'draft')
    }))

  it('改动对比和从飞书取回的评论只给作者看', () =>
    hosted(async (t) => {
      const { owner, li, id, add, list } = await start(t)
      const c = await add(owner, '写短一点', '收入增长四成')
      await owner.api('POST', `/documents/${id}/comments/submit`)
      await owner.api('PUT', `/documents/${id}`, { html: page('<p>增长四成</p>\n<p>第二段</p>') })
      t.store.saveComment({ ...t.store.comment(c)!, id: 'fromfeishu', origin: { id: 'x', replies: 1 }, notes: [{ author: 'user', from: 'feishu', text: '飞书里说的', at: 1 }] })
      assert.deepEqual((await list(owner)).map((x: any) => Boolean(x.change)), [true, true])
      assert.deepEqual((await list(li)).map((x: any) => [x.id, x.change]), [[c, undefined]])
      assert.equal((await li.api('POST', '/comments/fromfeishu/replies', { text: '?' })).status, 404)
    }))

  it('没有登录或者不能确认身份的人，看得到公开的文档，看不到评论', () =>
    hosted(async (t) => {
      const { owner, li, guest, id, add } = await start(t, 'public')
      const c = await add(owner, '机密的意见')
      const parts = async (b: Browser) => {
        const text = await (await b.request(`/d/${id}/`)).text()
        return ['id="review"', 'review.js', 'marker.js', 'data-source-line'].filter((x) => text.includes(x)).length
      }
      assert.deepEqual([await parts(li), await parts(guest)], [4, 0])
      assert.equal((await guest.api('GET', `/documents/${id}/comments`)).status, 401)
      t.mock.dismiss(USERS.li)
      assert.equal(await parts(li), 0)
      for (const [method, path, body] of [['GET', `/documents/${id}/comments`], ['POST', `/documents/${id}/comments`, { text: 'x' }], ['POST', `/comments/${c}/replies`, { text: 'x' }]] as const) assert.equal((await li.api(method, path, body)).status, 401, `${method} ${path}`)
    }, { expiresIn: 1 }))

  it('收回分享后，写过评论的人也不能再动它', () =>
    hosted(async (t) => {
      const { owner, li, id, add } = await start(t)
      const c = await add(li, '李四的意见')
      await owner.api('PUT', `/documents/${id}/share`, { share: 'private' })
      for (const [method, body] of [['PUT', { text: 'x' }], ['DELETE', undefined]] as const) assert.equal((await li.api(method, `/comments/${c}`, body)).status, 404)
      assert.equal((await li.api('POST', `/comments/${c}/replies`, { text: 'x' })).status, 404)
    }))

  it('告诉网页最新的内容是不是自己改的，别人改的不自动刷新', () =>
    hosted(async (t) => {
      const { owner, li, id } = await start(t, 'members', true)
      const mine = async (b: Browser) => (await b.api('GET', `/documents/${id}/comments`)).json.by_me
      assert.deepEqual([await mine(owner), await mine(li)], [true, false])
      await li.api('PUT', `/documents/${id}`, { html: page('<p>李四改的</p>') })
      assert.deepEqual([await mine(owner), await mine(li)], [false, true])
    }))
})

describe('本机使用', () => {
  it('分享没有意义，说明原因；不显示访问记录', async () => {
    const t = await setup()
    try {
      const { json: doc } = await t.api('POST', '/documents', { html: page('<p>x</p>') })
      const refused = await t.api('PUT', `/documents/${doc.id}/share`, { share: 'members' })
      assert.deepEqual([refused.status, refused.error.code], [409, 'LOCAL_ONLY'])
      const shown = await (await t.request(`/d/${doc.id}/`)).text()
      assert.ok(shown.includes('只有这台电脑能打开') && !shown.includes('data-panel="visits"') && shown.includes('data-panel="history"'))
      // 没有连接飞书时不知道作者是谁，不显示；连接后显示
      assert.doesNotMatch(shown, /class="avatar"/)
      await t.login()
      assert.match(await (await t.request(`/d/${doc.id}/`)).text(), /<p class="article-meta"><button[^>]*class="people"[\s\S]*?<b>示例用户<\/b>/)
    } finally {
      t.close()
    }
  })

  it('改成给多人使用后，管理员把原来的文档转给一个账号', () =>
    hosted(async (t) => {
      const { owner } = await people(t)
      t.store.insertDoc({ id: 'localdoc2345', owner: 'local', source_key: '', html: page('<p>本机写的</p>'), mode: 'feishu', style: '', title: '本机写的', excerpt: '', word_count: 1, created_at: 1, updated_at: 1 })
      assert.equal((await owner.request('/d/localdoc2345/')).status, 404)
      const home = join(t.home, 'installed')
      const run = async (...args: string[]) => (await promisify(execFile)(process.execPath, [join(import.meta.dirname, '../src/service.ts'), ...args], { env: { ...process.env, AIPAGE_HOME: home, BASE_URL: HOSTED, HOST: '0.0.0.0' } })).stdout
      mkdirSync(home)
      await run('init')
      appendFileSync(join(home, 'server.env'), `DATA_DIR=${t.config.dataDir}\n`)
      const list = await run('adopt')
      const [, number] = list.match(/(\d+) {2}示例用户/)!
      assert.match(list, /有 1 篇本机使用时写的文档/)
      assert.match(await run('adopt', number!), /已把 1 篇文档转给 示例用户/)
      assert.equal((await owner.request('/d/localdoc2345/')).status, 200)
      assert.match(await run('adopt'), /没有需要转的文档/)
    }))
})

describe('作者、协作者和访问记录', () => {
  it('别人改过之后，头像出现在作者后面', () =>
    hosted(async (t) => {
      const { owner, li } = await people(t)
      const { json: doc } = await owner.api('POST', '/documents', { html: page('<p>x</p>') })
      await owner.api('PUT', `/documents/${doc.id}/share`, { share: 'public', can_edit: true })
      const names = async (b: Browser) => (await (await b.request(`/d/${doc.id}/`)).text()).match(/class="people"[^>]*title="([^"]*)"/)![1]
      assert.equal(await names(li), '示例用户')
      const { json: open } = await li.api('GET', `/documents/${doc.id}/content`)
      assert.equal(open.recent, '示例用户')
      const { json: saved } = await li.api('PUT', `/documents/${doc.id}/content`, { base: open.updated_at, title: '测试', content: [{ type: 'paragraph', content: [{ type: 'text', text: '李四改的' }] }] })
      assert.match(saved.byline, /title="示例用户、李四"[\s\S]*<img class="avatar" src="https:\/\/img\.test\/li\.png"[\s\S]*<b>示例用户<\/b><span>李四 今天/)
      assert.equal(await names(owner), '示例用户、李四')
      const details = async (b: Browser) => (await (await b.request(`/d/${doc.id}/details`)).text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
      assert.match(await details(owner), /协作者 李四 今天 [\d:]+ 修改 权限 任何人可看 拿到链接的任何人都能查看，能登录这个服务的人可以编辑 你 作者，可以管理 .* 修改历史 访问记录 修改权限/)
      assert.match(await details(li), /你 可以编辑/)
      // 作者和别人同时改时，说明是谁改的
      const clash = await owner.api('PUT', `/documents/${doc.id}/content`, { base: open.updated_at, title: '测试', content: [] })
      assert.deepEqual([clash.status, clash.error.message], [409, '李四 刚刚改过这篇文档'])
    }))

  it('没有登录或者不能确认身份的人，在公开的文档里看不到任何人的姓名和头像', () =>
    hosted(async (t) => {
      const { owner, li, guest } = await people(t)
      const secrets = /示例用户|李四|img\.test|on_me|on_li|class="avatar|class="people/
      for (const [mode, html] of [['feishu', page('<p>x</p>')], ['free', '<!DOCTYPE html><html><head><meta name="mode" content="free"><title>海报</title></head><body><p>x</p></body></html>']] as const) {
        const { json: doc } = await owner.api('POST', '/documents', { html })
        await owner.api('PUT', `/documents/${doc.id}/share`, { share: 'public', can_edit: true })
        await li.api('PUT', `/documents/${doc.id}`, { html: html.replace('<p>x</p>', '<p>改过</p>') })
        await li.api('POST', `/documents/${doc.id}/comments`, { text: '李四的意见' })
        const all = async (b: Browser) => (await Promise.all(['', 'details', 'raw'].map((x) => b.request(`/d/${doc.id}/${x}`).then((r) => r.text())))).concat(await b.request(`/api/v1/documents/${doc.id}/export?format=html`).then((r) => r.text())).join('\n')
        assert.match(await all(li), secrets, `${mode} 登录的人看得到`)
        const seen = await all(guest)
        assert.ok(seen.includes('改过') && seen.includes('文档详情'), `${mode} 访客打得开`)
        assert.doesNotMatch(seen, secrets, `${mode} 访客`)
        if (mode === 'free') {
          t.mock.dismiss(USERS.li)
          // 他自己的文档列表和登录状态还在，只看和这篇文档有关的部分
          const page = await all(li)
          assert.ok(page.includes('改过'))
          assert.doesNotMatch(page, secrets, '不能确认身份的人')
        }
      }
    }, { expiresIn: 1 }))

  it('记下谁看过、看过几次；几分钟内刷新不重复算；作者自己不算', () =>
    hosted(async (t) => {
      const { owner, li, guest } = await people(t)
      const { json: doc } = await owner.api('POST', '/documents', { html: page('<p>x</p>') })
      const visits = async () => (await (await owner.request(`/d/${doc.id}/visits`)).text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
      assert.match(await visits(), /还没有其他人打开过/)
      await owner.api('PUT', `/documents/${doc.id}/share`, { share: 'public' })
      for (const b of [li, li, guest, guest, owner]) await b.request(`/d/${doc.id}/`)
      assert.match(await visits(), /1 位登录的用户看过，另外还有没登录的访客。 李四 1 次，最近 今天 [\d:]+ \? 没有登录的访客 2 次/)
      t.store.db.prepare('UPDATE visits SET last_at = last_at - 600000').run()
      await li.request(`/d/${doc.id}/`)
      assert.match(await visits(), /李四 2 次/)
    }))
})

describe('修改历史', () => {
  const history = async (b: Browser, id: string) =>
    [...(await (await b.request(`/d/${id}/history`)).text()).matchAll(/data-revision="(\d+)"[\s\S]*?<\/summary>/g)].map((m) => ({ id: Number(m[1]), text: m[0].replace(/^[^>]*>/, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() }))
  const edit = async (b: Browser, id: string, text: string, extra = {}) => {
    const { json: open } = await b.api('GET', `/documents/${id}/content`)
    return b.api('PUT', `/documents/${id}/content`, { base: open.updated_at, title: '测试', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }], ...extra })
  }
  const later = (t: T, minutes: number) => t.store.db.prepare('UPDATE revisions SET created_at = created_at - ?, updated_at = updated_at - ?').run(minutes * 60_000, minutes * 60_000)

  it('一个人连续的修改合成一版，换人或者停一会儿再改另起一版', () =>
    hosted(async (t) => {
      const { owner, li } = await people(t)
      const { json: doc } = await owner.api('POST', '/documents', { html: page('<p>一</p>') })
      await owner.api('PUT', `/documents/${doc.id}/share`, { share: 'members', can_edit: true })
      for (const text of ['一一', '一一一']) await edit(owner, doc.id, text)
      assert.equal((await history(owner, doc.id)).length, 1)
      await edit(li, doc.id, '李四的')
      await edit(li, doc.id, '李四的，继续')
      later(t, 6)
      await edit(li, doc.id, '李四后来又改')
      const list = await history(owner, doc.id)
      assert.deepEqual(list.map((r) => r.text.replace(/今天 [\d:]+|\d\d-\d\d [\d:]+/, '时间')), ['李四 时间 现在 多 1 字', '李四 时间 多 2 字', '户 示例用户 时间'])
      assert.match(await (await owner.request(`/d/${doc.id}/raw?revision=${list[1]!.id}`)).text(), /<p>李四的，继续<\/p>/)
      assert.equal((await owner.request(`/d/${doc.id}/raw?revision=999`)).status, 404)
      // 每一版只列这次改了什么；最新的一版直接带在列表里
      const changed = async (n: number) => (await (await owner.request(`/d/${doc.id}/history/${list[n]!.id}`)).text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      assert.deepEqual([await changed(0), await changed(2)], ['李四 的，继续 后来又改 查看这一版全文', '这是留下来的第一版，共 3 字。 查看这一版全文 恢复到这一版'])
      const panel = await (await owner.request(`/d/${doc.id}/history`)).text()
      assert.ok(panel.includes('<ins>后来又改</ins>') && !panel.includes('<iframe'))
      assert.equal((await owner.request(`/d/${doc.id}/history/999`)).status, 404)
      // 覆盖别处的修改时，被覆盖的那一版也留着
      const { json: open } = await owner.api('GET', `/documents/${doc.id}/content`)
      await edit(owner, doc.id, '标签页甲')
      await owner.api('PUT', `/documents/${doc.id}/content`, { base: open.updated_at, force: true, title: '测试', content: [] })
      const [, before] = await history(owner, doc.id)
      assert.match(await (await owner.request(`/d/${doc.id}/raw?revision=${before!.id}`)).text(), /标签页甲/)
    }))

  it('恢复旧版本时，图片也恢复成当时的样子', () =>
    hosted(async (t) => {
      const { owner } = await people(t)
      const { json: doc } = await owner.api('POST', '/documents', { html: page('<p>原来</p><img src="./a.svg">') })
      const { json: first } = await owner.api('PUT', `/documents/${doc.id}/files?ref=.%2Fa.svg`, SVG)
      later(t, 60)
      // 同一个地址换了图片，再把图片整个删掉
      await owner.api('PUT', `/documents/${doc.id}`, { html: page('<p>换图</p><img src="./a.svg">') })
      const { json: second } = await owner.api('PUT', `/documents/${doc.id}/files?ref=.%2Fa.svg`, new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>'))
      later(t, 60)
      await owner.api('PUT', `/documents/${doc.id}`, { html: page('<p>没图</p>') })
      const files = () => readdirSync(join(t.config.dataDir, 'assets', doc.id)).toSorted()
      assert.deepEqual(files(), [first.file, second.file].toSorted(), '旧版本用到的文件还在')
      const old = (await history(owner, doc.id)).at(-1)!
      assert.ok((await (await owner.request(`/d/${doc.id}/raw?revision=${old.id}`)).text()).includes(first.file))
      assert.equal((await owner.api('POST', `/documents/${doc.id}/restore`, { revision: old.id })).status, 200)
      const shown = await (await owner.request(`/d/${doc.id}/`)).text()
      assert.ok(/<p[^>]*>原来<\/p>/.test(shown) && shown.includes(first.file))
      assert.match((await history(owner, doc.id))[0]!.text, /恢复旧版本/)
      assert.equal((await owner.api('POST', `/documents/${doc.id}/restore`, { revision: 999 })).status, 404)
    }))

  it('源码没变、只换了数据文件也算一版，旧版本显示当时的数据，可以恢复', () =>
    hosted(async (t) => {
      const { owner, li } = await people(t)
      const csv = (text: string) => new TextEncoder().encode(text)
      const { json: doc } = await owner.api('POST', '/documents', { html: page('<table data="./a.csv"></table><table data="./b.csv"></table>') })
      await owner.api('PUT', `/documents/${doc.id}/share`, { share: 'members', can_edit: true })
      const { json: device } = await li.api('POST', '/auth/device')
      await li.request('/auth/device', { method: 'POST', body: new URLSearchParams({ code: device.user_code }) })
      const { token } = (await li.api('POST', '/auth/device/token', { device_code: device.device_code })).json
      const push = (ref: string, text: string) => t.browser().api('PUT', `/documents/${doc.id}/files?ref=${encodeURIComponent(ref)}`, csv(text), { headers: { authorization: `Bearer ${token}` } })
      for (const [ref, text] of [['./a.csv', '名称,数量\n旧的甲,1'], ['./b.csv', '名称,数量\n旧的乙,2']] as const) await push(ref, text)
      later(t, 10)
      const before = t.store.docById(doc.id)!
      // 一次提交换了两个文件
      for (const [ref, text] of [['./a.csv', '名称,数量\n新的甲,1'], ['./b.csv', '名称,数量\n新的乙,2']] as const) await push(ref, text)
      const now = t.store.docById(doc.id)!
      assert.ok(now.updated_at > before.updated_at)
      assert.equal(now.updated_by, t.store.contributors(doc.id)[0]!.user, '记在换文件的人名下')
      const [latest, old, ...rest] = await history(owner, doc.id)
      assert.equal(rest.length, 0)
      assert.match(latest!.text, /李四 今天 [\d:]+ 现在 通过命令行提交/)
      assert.match(await (await owner.request(`/d/${doc.id}/history/${latest!.id}`)).text(), /<p>换了文件：\.\/a\.csv、\.\/b\.csv<\/p>/)
      const shown = async (path: string) => [...(await (await owner.request(path)).text()).matchAll(/[新旧]的[甲乙]/g)].map(([x]) => x)
      assert.deepEqual([await shown(`/d/${doc.id}/raw?revision=${old!.id}`), await shown(`/d/${doc.id}/`)], [['旧的甲', '旧的乙'], ['新的甲', '新的乙']])
      assert.equal((await owner.api('POST', `/documents/${doc.id}/restore`, { revision: old!.id })).status, 200)
      assert.deepEqual(await shown(`/d/${doc.id}/`), ['旧的甲', '旧的乙'])
      const [restored, replaced] = await history(owner, doc.id)
      assert.match(restored!.text, /恢复旧版本/)
      assert.deepEqual(await shown(`/d/${doc.id}/raw?revision=${replaced!.id}`), ['新的甲', '新的乙'])
    }))

  it('最多留 100 版，不再用到的文件跟着清理', () =>
    hosted(async (t) => {
      const { owner } = await people(t)
      const { json: doc } = await owner.api('POST', '/documents', { html: page('<img src="./a.svg">') })
      await owner.api('PUT', `/documents/${doc.id}/files?ref=.%2Fa.svg`, SVG)
      for (let i = 0; i < 101; i++) {
        later(t, 6)
        await owner.api('PUT', `/documents/${doc.id}`, { html: page(`<p>${i}</p>`) })
      }
      assert.equal((await history(owner, doc.id)).length, 100)
      const dir = join(t.config.dataDir, 'assets', doc.id)
      const { utimesSync } = await import('node:fs')
      for (const file of readdirSync(dir)) utimesSync(join(dir, file), 1, 1)
      later(t, 6)
      await owner.api('PUT', `/documents/${doc.id}`, { html: page('<p>最后</p>') })
      assert.deepEqual(readdirSync(dir), [])
    }))

  it('升级前写的文档，第一次修改时把原来的内容补成一版', () =>
    hosted(async (t) => {
      const { owner } = await people(t)
      const { json: doc } = await owner.api('POST', '/documents', { html: page('<p>升级前</p>') })
      t.store.db.prepare('DELETE FROM revisions').run()
      assert.match(await (await owner.request(`/d/${doc.id}/history`)).text(), /从下一次修改开始/)
      await edit(owner, doc.id, '升级后')
      const list = await history(owner, doc.id)
      assert.equal(list.length, 2)
      assert.match(await (await owner.request(`/d/${doc.id}/raw?revision=${list[1]!.id}`)).text(), /升级前/)
    }))

  it('旧的数据库能直接打开，文档默认只有自己能看', async () => {
    const t = await setup()
    try {
      const file = join(t.home, 'old.db')
      const old = new DatabaseSync(file)
      const schema = readFileSync(join(import.meta.dirname, '../src/db.ts'), 'utf8').match(/CREATE TABLE IF NOT EXISTS documents \([\s\S]*?\) STRICT;/)![0]
      old.exec(schema)
      old.prepare(`INSERT INTO documents (id, owner, title, mode, html, excerpt, word_count, created_at, updated_at) VALUES ('a', 'on_me', '旧', 'feishu', '', '', 0, 1, 1)`).run()
      old.close()
      const store = new Store(file)
      const doc = store.docById('a')!
      assert.deepEqual([doc.share, doc.can_edit, doc.updated_by], ['private', false, ''])
      store.close()
      new Store(file).close()
    } finally {
      t.close()
    }
  })
})

describe('命令行分享', () => {
  it('share 命令的参数和提示', async () => {
    const t = await setup()
    try {
      writeFileSync(join(t.home, 'a.html'), page('<p>x</p>'))
      const { json: doc } = await t.cli(['push', 'a.html'])
      const [local, usage, missing] = await Promise.all([t.cli(['share', doc.id, 'members']), t.cli(['share', doc.id]), t.cli(['share', 'abcdefghjkmn', 'private'])])
      assert.deepEqual([local.error.code, usage.code, missing.code], ['LOCAL_ONLY', 2, 5])
      assert.equal((await t.cli(['share', doc.id, 'private'])).json.share, 'private')
    } finally {
      t.close()
    }
  })
})
