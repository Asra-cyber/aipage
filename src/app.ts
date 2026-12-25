import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { bearer, type Env, privateApi, publicApi } from './api.ts'
import { Auth, GUEST, LOGIN_SECONDS, safeNext, SESSION_SECONDS } from './auth.ts'
import { DEFAULT_URL } from './cli/client.ts'
import { canonicalUrl, canSetupInBrowser, type Config, isConfigured, isTrustedHost, saveCredentials } from './config.ts'
import type { Doc, Store } from './db.ts'
import { ApiError } from './errors.ts'
import { CLI_PACKAGE, IMPORT_MAP, LIBRARIES, linkedHead, PUBLIC_DIR, standalonePage, VENDOR } from './export.ts'
import { AuthExpiredError, RateLimiter } from './feishu/http.ts'
import { EMBED_HOSTS } from './format/embeds.ts'
import { PALETTES } from './format/palettes.ts'
import { parseCloudDoc } from './format/parse.ts'
import { renderCloudDoc } from './format/render.ts'
import { readSource } from './format/source.ts'
import { tocOf } from './format/text.ts'
import { assembleFree, MERMAID_START } from './free/page.ts'
import { STYLES, TEMPLATES, templateSource } from './free/presets.ts'
import { extensionOf, fileResponse } from './lib/files.ts'
import { Library } from './library.ts'
import { MAX_FILE_BYTES } from './media.ts'
import { allows, type Role } from './sharing.ts'
import { VERSION } from './version.ts'
import { detailPage } from './views/detail.ts'
import { homePage } from './views/home.ts'
import type { Theme } from './views/layout.ts'
import { devicePage, loginPage, missingPage, setupPage, waitingPage } from './views/login.ts'
import { aiPage, templatesPage } from './views/pages.ts'
import { changesPanel, detailsPanel, historyPanel, visitsPanel } from './views/panels.ts'

const CSP = [
  "default-src 'self'",
  `script-src 'self' 'sha256-${createHash('sha256').update(IMPORT_MAP).digest('base64')}'`, // 编辑器的模块地址表只能写在页面里
  "style-src 'self' 'unsafe-inline'", // 列宽、图片宽度与公式排版使用行内样式
  "img-src 'self' data: https: http:", // 文档里可以引用网络图片
  `frame-src 'self' ${EMBED_HOSTS.map((h) => `https://${h}`).join(' ')}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ')

/** 自由排版的网页可能带脚本。放进沙盒后它没有本站身份，读不到 Cookie，也不能调用本站接口 */
const FREE_CSP = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals allow-downloads; frame-ancestors 'self'"

/** 外部链接在新窗口打开；切换编辑模式时记住滚动位置。只在预览时加入，不会出现在导出的文件里 */
const FREE_PREVIEW = `<script>(()=>{addEventListener('click',e=>{const a=e.target.closest&&e.target.closest('a[href]');if(a&&/^https?:/.test(a.getAttribute('href')))a.target='_blank'},true);if(parent===window)return;addEventListener('message',e=>{if(e.source===parent&&e.data&&typeof e.data.scrollTo==='number')scrollTo({top:e.data.scrollTo,behavior:'instant'})});addEventListener('scroll',()=>parent.postMessage({scrolled:scrollY},'*'),{passive:true})})()</script>`
const FREE_EDIT = '<script src="/static/free-edit.js"></script>'

/** 缩略图不运行脚本，流程图的位置留空 */
const THUMB_CSS = '<style>pre.mermaid{height:260px;color:transparent!important}</style>'

/** 可以在浏览器中直接展示的附件类型，其余一律按下载处理 */
const INLINE_TYPES = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg', 'mp4', 'm4v', 'mov', 'webm', 'mp3', 'm4a', 'aac', 'wav', 'ogg', 'pdf',
])

export function createApp(config: Config, store: Store): Hono<Env> {
  const auth = new Auth(config, store, new RateLimiter(config.intervalScale))
  const library = new Library(config, store, auth)
  const secure = config.baseUrl.startsWith('https://')
  const cookie = { httpOnly: true, sameSite: 'Lax', path: '/', secure } as const
  const origin = new URL(config.baseUrl).origin

  const app = new Hono<Env>()

  const themeOf = (c: Context): Theme => {
    const value = getCookie(c, 'theme')
    return value === 'light' || value === 'dark' ? value : ''
  }

  /** 登录页：对外服务的入口，以及登录出错时的说明。本机点登录会直接去飞书，不经过这里 */
  const showLogin = async (c: Context, status: 200 | 400, next: string, error?: string) => {
    const base = { theme: themeOf(c), error, redirectUri: auth.redirectUri, local: auth.local }
    const appStatus = isConfigured(config) ? await auth.app.status(auth.redirectUri) : null
    if (!appStatus || (appStatus.rejected && canSetupInBrowser(config))) {
      return c.html(
        setupPage({ ...base, error: error ?? appStatus?.problem, appId: config.appId, formAllowed: canSetupInBrowser(config) }),
        status,
      )
    }
    return c.html(
      loginPage({
        ...base, next, status: appStatus,
        safetyUrl: auth.app.safetyUrl(), permissionUrl: auth.app.permissionUrl(appStatus.missing),
      }),
      status,
    )
  }

  app.use(async (c, next) => {
    if (!isTrustedHost(config, c.req.header('host') ?? new URL(c.req.url).host)) return c.text('请求地址不正确', 403)
    // 浏览器发出的写请求都带 Origin，只接受本站页面发起的。命令行不带 Origin，但网页表单必须带
    const isWrite = c.req.method !== 'GET' && c.req.method !== 'HEAD'
    const from = c.req.header('origin')
    if (isWrite && from !== origin && (from !== undefined || !c.req.path.startsWith('/api/v1/'))) {
      return c.json({ error: { code: 'FORBIDDEN', message: `请求来源不正确，请通过 ${origin} 访问` } }, 403)
    }
    const canonical = c.req.method === 'GET' && !c.req.path.startsWith('/api/') && canonicalUrl(config, new URL(c.req.url))
    if (canonical) return c.redirect(canonical)
    await next()
    const h = c.res.headers
    if (!h.has('content-security-policy')) h.set('content-security-policy', CSP)
    h.set('x-content-type-options', 'nosniff')
    h.set('referrer-policy', 'same-origin')
  })

  // 不登录就能访问的接口只收很小的请求，避免被人用超大的内容占满内存。需要登录的接口在确认身份后再放宽
  const limit = (maxSize: number) => bodyLimit({ maxSize, onError: () => { throw new ApiError(413, 'TOO_LARGE', '请求内容过大') } })
  const [small, normal, upload] = [limit(64 * 1024), limit(32 * 1024 * 1024), limit(MAX_FILE_BYTES + 1024)]
  const needsLogin = (path: string) => path.startsWith('/api/v1/') && !path.startsWith('/api/v1/auth/')
  app.use((c, next) => (needsLogin(c.req.path) ? next() : small(c, next)))

  app.onError((err, c) => {
    const isApi = c.req.path.startsWith('/api/')
    if (err instanceof RangeError && err.message.includes('call stack')) err = new ApiError(400, 'INVALID_ARGUMENT', '内容嵌套得太深，无法处理')
    if (err instanceof ApiError) {
      return isApi ? c.json({ error: { code: err.code, message: err.message, hint: err.hint, ...err.detail } }, err.status) : c.text(err.message, err.status)
    }
    if (err instanceof AuthExpiredError) {
      if (isApi) return c.json({ error: { code: 'AUTH_REQUIRED', message: err.message } }, 401)
      return showLogin(c, 400, c.req.path.startsWith('/d/') ? c.req.path : '/', err.message)
    }
    if (isApi && err instanceof SyntaxError) return c.json({ error: { code: 'INVALID_ARGUMENT', message: '请求内容不是合法的 JSON' } }, 400)
    console.error(`[${c.req.method} ${c.req.path}]`, err)
    return isApi ? c.json({ error: { code: 'INTERNAL', message: err.message } }, 500) : c.text('服务出错，请稍后重试', 500)
  })

  // ── 静态资源 ──
  const immutable = { 'cache-control': 'public, max-age=3600' }
  app.get('/static/katex/katex.min.css', (c) => fileResponse(VENDOR.katexCss, c.req.raw, immutable))
  app.get('/static/katex/fonts/:file{[\\w-]+\\.\\w+}', (c) =>
    fileResponse(join(VENDOR.katexFonts, c.req.param('file')), c.req.raw, immutable),
  )
  app.get('/static/lib/:file{[\\w-]+\\.js}', (c) => {
    const path = LIBRARIES.get(c.req.param('file').replace(/\.js$/, ''))
    return path ? fileResponse(path, c.req.raw, { ...immutable, 'content-type': 'text/javascript; charset=utf-8' }) : c.notFound()
  })
  app.get('/static/mermaid.min.js', (c) => fileResponse(VENDOR.mermaid, c.req.raw, immutable))
  app.get('/static/:file{[\\w-]+\\.\\w+}', (c) => fileResponse(join(PUBLIC_DIR, c.req.param('file')), c.req.raw))

  // ── 登录 ──
  app.get('/login', async (c) => {
    const next = safeNext(c.req.query('next'))
    const manual = c.req.query('manual') === '1' && canSetupInBrowser(config) && (await auth.needsApp())
    return auth.local && !manual ? c.redirect(`/auth/login?next=${encodeURIComponent(next)}`) : showLogin(c, 200, next)
  })

  // 不想自动创建应用时，手动填写凭证。凭证有效期间不能修改
  app.post('/setup', async (c) => {
    if (!canSetupInBrowser(config) || !(await auth.needsApp())) return c.redirect('/login', 303)
    const form = await c.req.parseBody()
    const appId = String(form.app_id ?? '').trim()
    const appSecret = String(form.app_secret ?? '').trim()
    const again = (error: string) =>
      c.html(setupPage({ theme: themeOf(c), error, redirectUri: auth.redirectUri, appId, formAllowed: true, local: auth.local }), 400)
    if (!/^cli_\w+$/.test(appId) || !appSecret) return again('请填写以 cli_ 开头的 App ID，以及 App Secret')
    try {
      await auth.app.tenantToken(appId, appSecret)
    } catch (err) {
      return again((err as Error).message)
    }
    saveCredentials(config, { appId, appSecret })
    auth.app.forget()
    return c.redirect('/login', 303)
  })

  app.get('/auth/login', async (c) => {
    const next = safeNext(c.req.query('next'))
    const entry = await auth.enter(next)
    if (!entry) return showLogin(c, 200, next)
    if ('step' in entry) return c.html(waitingPage({ theme: themeOf(c), next, step: entry.step, manual: canSetupInBrowser(config), existing: Boolean(config.appId) }))
    setCookie(c, 'login', entry.sealed, { ...cookie, maxAge: LOGIN_SECONDS })
    return c.redirect(entry.url)
  })

  // 本机服务：打开飞书的确认页，同时在后台等待结果
  app.get('/auth/connect/open', async (c) => {
    const step = c.req.query('step') === 'login' ? 'login' : 'app'
    if (!auth.local || (step === 'app' && config.secretFromEnv)) return c.redirect('/login')
    return c.redirect(await auth.connect(step))
  })
  app.get('/auth/connect/status', (c) => (auth.local ? c.json(auth.connector.status(), 200, { 'cache-control': 'no-store' }) : c.notFound()))

  app.get('/auth/callback', async (c) => {
    const sealed = getCookie(c, 'login')
    deleteCookie(c, 'login', cookie)
    const { code, state, error } = c.req.query()
    if (error) return showLogin(c, 400, '/', '你取消了授权')
    if (!code || !state) return showLogin(c, 400, '/', '登录请求不完整，请重新登录')
    const { session, next } = await auth.complete(sealed, state, code)
    if (session) setCookie(c, 'session', session, { ...cookie, maxAge: SESSION_SECONDS })
    return c.redirect(next)
  })

  app.post('/auth/logout', (c) => {
    auth.logout(getCookie(c, 'session'))
    deleteCookie(c, 'session', cookie)
    return c.redirect(auth.local ? '/' : '/login')
  })

  // 安装包里没有私密内容，npm 下载时也不带登录信息
  app.get('/cli/aipage.tgz', (c) => fileResponse(CLI_PACKAGE, c.req.raw, { 'cache-control': 'no-store' }))

  /** 公开的文档不登录也能看。只放行到按 id 打开文档的地方，能看什么由 library.access 决定 */
  const guestOf = (id: string | undefined) => (id && library.isPublic(id) ? GUEST : undefined)

  // ── 接口，网页和命令行共用 ──
  app.route('/api/v1', publicApi(config, auth, VERSION))
  app.use('/api/v1/*', async (c, next) => {
    const token = bearer(c.req.header('authorization'))
    const shared = c.req.method === 'GET' ? c.req.path.match(/^\/api\/v1\/documents\/([^/]+)\/export$/)?.[1] : undefined
    const viewer = auth.viewer(token ?? getCookie(c, 'session')) ?? guestOf(shared)
    if (!viewer) throw new AuthExpiredError('尚未登录或登录已过期')
    c.set('viewer', viewer)
    // 浏览器的写请求都带 Origin，命令行不带
    c.set('via', token || !c.req.header('origin') ? 'cli' : 'web')
    if (!viewer.guest) await library.welcome(viewer)
    await (/\/files$/.test(c.req.path) ? upload : normal)(c, next)
    if (!c.res.headers.has('cache-control')) c.res.headers.set('cache-control', 'private, no-store')
  })
  app.route('/api/v1', privateApi(config, store, library))
  app.post('/api/v1/logout', (c) => {
    auth.logout(bearer(c.req.header('authorization')))
    return c.json({ ok: true })
  })
  app.all('/api/*', () => {
    throw new ApiError(404, 'NOT_FOUND', '接口不存在')
  })

  const toLogin = (c: Context) => {
    const { pathname, search } = new URL(c.req.url)
    return c.redirect(pathname === '/' ? '/login' : `/login?next=${encodeURIComponent(pathname + search)}`)
  }

  // ── 网页。本机使用时不要求登录 ──
  app.use(async (c, next) => {
    const viewer = auth.viewer(getCookie(c, 'session')) ?? guestOf(c.req.path.match(/^\/d\/([^/]+)/)?.[1])
    if (!viewer) return toLogin(c)
    c.set('viewer', viewer)
    if (!viewer.guest) await library.welcome(viewer)
    await next()
    if (!c.res.headers.has('cache-control')) c.res.headers.set('cache-control', 'private, no-cache')
  })

  // 批准命令行登录
  app.get('/auth/device', (c) => {
    const { user } = c.get('viewer')
    const code = c.req.query('code') ?? ''
    return user ? c.html(devicePage({ theme: themeOf(c), user, code, state: auth.hasPendingDevice(code) ? 'confirm' : 'expired' })) : c.redirect('/')
  })
  app.post('/auth/device', async (c) => {
    const { user } = c.get('viewer')
    if (!user) return c.redirect('/')
    const code = String((await c.req.parseBody()).code ?? '')
    return c.html(devicePage({ theme: themeOf(c), user, code, state: auth.approveDevice(code, user.open_id) ? 'done' : 'expired' }))
  })

  app.get('/', (c) => {
    const viewer = c.get('viewer')
    return c.html(homePage({ viewer, docs: store.docs(viewer.owner).map((d) => ({ ...d, share: library.shareOf(d) })), settings: store.settings(viewer.owner), theme: themeOf(c), timeZone: config.timeZone }))
  })

  app.get('/ai', (c) =>
    c.html(
      aiPage({
        viewer: c.get('viewer'), settings: store.settings(c.get('viewer').owner), theme: themeOf(c), local: auth.local,
        installCommand: `npm install -g ${config.baseUrl}/cli/aipage.tgz`,
        loginCommand: `aipage login${config.baseUrl === DEFAULT_URL ? '' : ` --url ${config.baseUrl}`}`,
      }),
    ),
  )

  const freeHtml = (c: Context, page: string) => {
    c.header('content-security-policy', FREE_CSP)
    return c.html(page)
  }

  app.get('/templates', (c) => c.html(templatesPage({ viewer: c.get('viewer'), theme: themeOf(c), palette: store.settings(c.get('viewer').owner).palette })))
  app.get('/templates/:mode/:name', (c) => {
    const template = TEMPLATES.find((t) => t.mode === c.req.param('mode') && t.name === c.req.param('name'))
    if (!template) return c.notFound()
    const look = [...STYLES, ...PALETTES].find((s) => s.name === c.req.query(template.mode === 'free' ? 'style' : 'palette'))?.name
    const source = readSource(templateSource(template, look))
    if (template.mode === 'free') return freeHtml(c, assembleFree(source, () => undefined, FREE_PREVIEW))
    const doc = parseCloudDoc(source, config.timeZone)
    const article = renderCloudDoc(doc, { timeZone: config.timeZone, asset: () => undefined })
    return c.html(standalonePage(doc.title, article, tocOf(doc.blocks, doc.roots), linkedHead(article.features, doc.palette), themeOf(c)))
  })

  /** 文档的各个页面。默认只有所有者可以打开，对别人开放的要写明 need */
  app.use('/d/*', async (c, next) => {
    try {
      await next()
    } finally {
      c.res.headers.set('x-robots-tag', 'noindex')
    }
  })
  const openDoc = async (c: Context<Env>, need: Role = 'owner') => {
    const found = await library.access(c.get('viewer'), c.req.param('id') ?? '')
    return found && allows(found.role, need) ? found : undefined
  }

  app.get('/d/:id', (c) => c.redirect(`/d/${encodeURIComponent(c.req.param('id'))}/`, 301))

  app.get('/d/:id/', async (c) => {
    const viewer = c.get('viewer')
    const found = await openDoc(c, 'reader')
    if (!found) return c.html(missingPage({ theme: themeOf(c) }), 404)
    const { doc, role } = found
    library.recordVisit(doc, viewer)
    const article = doc.mode === 'feishu' ? await library.article(doc, { lines: !found.guest }) : undefined
    return c.html(
      detailPage({
        viewer, doc, role, comments: !found.guest, docs: viewer.guest ? [] : store.docs(viewer.owner), people: library.people(doc, found.guest), share: library.shareOf(doc), shareLimit: config.shareLimit, local: auth.local, url: `${config.baseUrl}/d/${doc.id}/`,
        theme: themeOf(c), tocClosed: getCookie(c, 'toc') === 'closed', reviewClosed: getCookie(c, 'review') === 'closed', live: found.guest ? 0 : library.review.live(doc, viewer.owner), timeZone: config.timeZone,
        article,
      }),
    )
  })

  // 右上角菜单里的面板
  app.get('/d/:id/details', async (c) => {
    const found = await openDoc(c, 'reader')
    if (!found) return c.notFound()
    return c.html(detailsPanel({ ...found, share: library.shareOf(found.doc), people: library.people(found.doc, found.guest), local: auth.local, guest: Boolean(found.guest), timeZone: config.timeZone }))
  })
  app.get('/d/:id/history', async (c) => {
    const found = await openDoc(c)
    if (!found) return c.notFound()
    const revisions = library.revisions(found.doc)
    return c.html(historyPanel({ revisions, latest: revisions[0] ? changesOf(found.doc, revisions[0].id) : '', personOf: (id) => library.person(id), timeZone: config.timeZone }))
  })
  const changesOf = (doc: Doc, id: number) => {
    const found = library.comparison(doc, id)
    return found ? changesPanel({ doc, latest: library.revisions(doc)[0]?.id === id, ...found }) : ''
  }
  /** 某一版改了哪些地方，在修改历史里点开时取 */
  app.get('/d/:id/history/:revision', async (c) => {
    const found = await openDoc(c)
    const changes = found && changesOf(found.doc, Number(c.req.param('revision')))
    return changes ? c.html(changes) : c.notFound()
  })
  app.get('/d/:id/visits', async (c) => {
    const found = await openDoc(c)
    return found ? c.html(visitsPanel({ visits: store.visits(found.doc.id), personOf: (id) => library.person(id), timeZone: config.timeZone })) : c.notFound()
  })

  /** 单独的网页，用于全屏查看、缩略图、旧版本的预览，以及自由排版的显示和编辑 */
  app.get('/d/:id/raw', async (c) => {
    const { edit, thumb, revision, review } = c.req.query()
    const found = await openDoc(c, revision !== undefined ? 'owner' : edit !== undefined ? 'editor' : 'reader')
    const shown = found && (revision === undefined ? { doc: found.doc } : library.revision(found.doc, Number(revision)))
    if (!shown) return c.notFound()
    const { doc, files } = { files: undefined, ...shown }
    const small = thumb !== undefined
    if (doc.mode === 'free') {
      const editing = edit !== undefined
      const marking = review !== undefined && !editing && !small && revision === undefined && !found.guest
      return freeHtml(c, await library.freePage(doc, {
        files, edit: editing, lines: marking,
        extraHead: small ? THUMB_CSS : (editing ? FREE_EDIT : '') + FREE_PREVIEW + (marking ? '<script src="/static/marker.js" data-frame></script>' : ''),
        mermaid: small ? '' : `<script src="/static/mermaid.min.js"></script><script>${MERMAID_START}</script>`,
      }))
    }
    const article = await library.article(doc, { files })
    return c.html(standalonePage(article.inspection.title, article, article.inspection.toc, linkedHead(article.features, article.inspection.style, small), themeOf(c)))
  })

  app.get('/d/:id/assets/:file{[\\w-]+\\.\\w+}', async (c) => {
    const found = await openDoc(c, 'reader')
    if (!found) return c.notFound()
    const file = c.req.param('file')
    const ext = extensionOf(file)
    return fileResponse(join(library.assetDir(found.doc.id), file), c.req.raw, {
      // 附件来自文档，不能让其中的脚本以本站身份执行。PDF 阅读器在 sandbox 下无法工作，它本身不执行页面脚本
      ...(ext === 'pdf' ? {} : { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" }),
      ...(INLINE_TYPES.has(ext) ? {} : { 'content-disposition': 'attachment', 'content-type': 'application/octet-stream' }),
    })
  })

  return app
}
