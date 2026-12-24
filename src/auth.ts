import { canSetupInBrowser, type Config, isConfigured, isLocal, saveCredentials } from './config.ts'
import type { Store, User } from './db.ts'
import { FeishuApp } from './feishu/app.ts'
import { Connector, type Step } from './feishu/connect.ts'
import { AuthExpiredError, FeishuHttp, type RateLimiter } from './feishu/http.ts'
import { decrypt, digest, encrypt, randomCode, randomToken, safeEqual } from './lib/crypto.ts'

export const SESSION_SECONDS = 14 * 86400
export const LOGIN_SECONDS = 600
const CLI_SESSION_SECONDS = 90 * 86400
/** 同时等待批准的命令行登录上限，防止被无限占用内存 */
const MAX_PENDING = 100
const REFRESH_AHEAD = 5 * 60_000

export interface TokenResponse {
  code?: number
  access_token?: string
  expires_in?: number
  refresh_token?: string
  refresh_token_expires_in?: number
  error?: string
  error_description?: string
}

interface LoginAttempt {
  state: string
  next: string
  expires: number
}

interface Pending {
  userCode: string
  openId: string
  expires: number
}

/** 当前是谁在用。user 是已连接的飞书账号，转成飞书文档时需要 */
export interface Viewer {
  owner: string
  user?: User
  /** 点登录时，要在新标签页打开的飞书确认页。没有时直接跳转到授权页 */
  confirm?: Step
  /** 没有登录，只能看公开的文档 */
  guest?: boolean
}

/** 本机使用时文档的归属 */
export const LOCAL_OWNER = 'local'
export const GUEST: Viewer = { owner: '', guest: true }

const isConnected = (user: User) => Math.max(user.access_expires_at, user.refresh_expires_at) > Date.now()

/** 只允许跳回站内路径，避免登录后被带到外部网站 */
export const safeNext = (next: string | undefined) => (next && /^\/(?![/\\])/.test(next) ? next : '/')

export class Auth {
  readonly app: FeishuApp
  readonly connector: Connector
  readonly local: boolean
  private readonly config: Config
  private readonly store: Store
  private readonly limiter: RateLimiter
  private readonly refreshing = new Map<string, Promise<string>>()
  private readonly devices = new Map<string, Pending>()
  private byConfirm = false

  constructor(config: Config, store: Store, limiter: RateLimiter) {
    this.app = new FeishuApp(config)
    this.local = isLocal(config)
    this.config = config
    this.store = store
    this.limiter = limiter
    this.connector = new Connector(
      config,
      async (app) => {
        saveCredentials(config, app)
        this.app.forget()
        await this.checkRedirect()
      },
      async (token) => void (await this.adopt(token)),
    )
    this.checkRedirect().catch(() => {})
  }

  /** 一键创建的应用没有登记回调地址，也不能通过接口登记，本机使用时改为在飞书里确认登录 */
  private async checkRedirect(): Promise<boolean> {
    if (!isConfigured(this.config)) return false
    const { redirectReady } = await this.app.status(this.redirectUri)
    this.byConfirm = this.local && !redirectReady
    return redirectReady
  }

  get redirectUri() {
    return `${this.config.baseUrl}/auth/callback`
  }

  /** 还没有可用的飞书应用。本机服务可以在网页上直接创建 */
  async needsApp(): Promise<boolean> {
    return !isConfigured(this.config) || (await this.app.status(this.redirectUri)).rejected
  }

  /**
   * 点了登录之后去哪里：
   * 能直接授权时返回授权页；缺应用，或应用没有登记回调地址时，本机服务返回要在飞书里确认的步骤；
   * 对外服务返回 null，由页面提示管理员。设备授权容易被用来冒充他人登录，所以只在本机使用。
   */
  async enter(next: string): Promise<{ url: string; sealed: string } | { step: Step } | null> {
    if (await this.needsApp()) return canSetupInBrowser(this.config) ? { step: 'app' } : null
    if (await this.checkRedirect()) return this.begin(next)
    return this.local ? { step: 'login' } : null
  }

  /** 开始一次确认，返回要在飞书里打开的地址 */
  async connect(step: Step): Promise<string> {
    return this.connector.start(step, step === 'login' ? (await this.app.status(this.redirectUri)).scopes : [])
  }

  /** 返回授权页地址，以及需要存入 Cookie 的登录凭据（加密） */
  private async begin(next: string): Promise<{ url: string; sealed: string }> {
    const { scopes } = await this.app.status(this.redirectUri)
    const attempt: LoginAttempt = {
      state: randomToken(24),
      next: safeNext(next),
      expires: Date.now() + LOGIN_SECONDS * 1000,
    }
    const url = new URL('/open-apis/authen/v1/authorize', this.config.accountsBase)
    url.search = new URLSearchParams({
      client_id: this.config.appId,
      response_type: 'code',
      redirect_uri: this.redirectUri,
      scope: scopes.join(' '),
      state: attempt.state,
      // 不用 PKCE：飞书的 v3 换令牌接口还不支持授权页的 PKCE，会报 PKCE code challenge failed。
      // state 存在加密的 Cookie 里，只有发起登录的浏览器能完成，换令牌还需要 App Secret
    }).toString()
    return { url: url.href, sealed: encrypt(JSON.stringify(attempt), this.config.secret) }
  }

  /** 用授权码换取令牌。本机模式只记住这个账号，其他情况还会建立会话 */
  async complete(sealed: string | undefined, state: string, code: string): Promise<{ session?: string; next: string }> {
    const plain = sealed && decrypt(sealed, this.config.secret)
    const attempt = plain ? (JSON.parse(plain) as LoginAttempt) : null
    if (!attempt || attempt.expires < Date.now() || !safeEqual(attempt.state, state)) {
      throw new AuthExpiredError('登录请求已失效，请重新登录')
    }
    const token = await this.requestToken({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri,
    })
    const openId = await this.adopt(token)
    return { ...(this.local ? {} : { session: this.openSession(openId, SESSION_SECONDS) }), next: attempt.next }
  }

  /** 保存授权得到的令牌。本机模式只保留一个账号 */
  private async adopt(token: TokenResponse): Promise<string> {
    const http = new FeishuHttp(this.config.openBase, this.limiter, async () => token.access_token!)
    const info = await http.json<{ open_id: string; union_id?: string; name: string; avatar_thumb?: string }>(
      'GET',
      '/open-apis/authen/v1/user_info',
    )
    const user = {
      open_id: info.open_id,
      union_id: info.union_id || info.open_id,
      name: info.name,
      avatar_url: info.avatar_thumb ?? '',
      ...this.seal(token),
    }
    this.store.saveUser(user)
    if (this.local) this.store.deleteUsers(user.open_id)
    return user.open_id
  }

  private openSession(openId: string, seconds: number): string {
    const session = randomToken()
    this.store.createSession(digest(session, this.config.secret), openId, Date.now() + seconds * 1000)
    return session
  }

  /** 以指定用户身份访问飞书接口 */
  client(openId: string): FeishuHttp {
    return new FeishuHttp(this.config.openBase, this.limiter, () => this.accessToken(openId))
  }

  // ── 命令行登录 ──

  /** 命令行申请登录，用户在浏览器里核对代码后批准（与 OAuth 设备授权流程一致） */
  beginDevice() {
    prune(this.devices)
    if (this.devices.size >= MAX_PENDING) throw new Error('等待批准的登录请求过多，请稍后重试')
    // 会写进命令行，只用字母和数字：以 - 开头会被当成参数
    const deviceCode = randomCode(48)
    const userCode = randomCode(8)
    this.devices.set(deviceCode, { userCode, openId: '', expires: Date.now() + LOGIN_SECONDS * 1000 })
    return {
      device_code: deviceCode,
      user_code: userCode,
      verification_url: `${this.config.baseUrl}/auth/device?code=${userCode}`,
      expires_in: LOGIN_SECONDS,
      interval: 2,
    }
  }

  hasPendingDevice(userCode: string): boolean {
    prune(this.devices)
    return [...this.devices.values()].some((d) => d.userCode === userCode && !d.openId)
  }

  approveDevice(userCode: string, openId: string): boolean {
    prune(this.devices)
    const device = [...this.devices.values()].find((d) => d.userCode === userCode && !d.openId)
    if (device) device.openId = openId
    return Boolean(device)
  }

  /** 返回 null 表示还在等待用户批准 */
  claimDevice(deviceCode: string): string | null {
    prune(this.devices)
    const device = this.devices.get(deviceCode)
    if (!device) throw new AuthExpiredError('登录请求已过期，请重新运行 aipage login')
    if (!device.openId) return null
    this.devices.delete(deviceCode)
    return this.openSession(device.openId, CLI_SESSION_SECONDS)
  }

  /** 数据库里只有会话的摘要，泄露后也无法直接登录 */
  viewer(session: string | undefined): Viewer | undefined {
    if (this.local) {
      const user = this.store.onlyUser()
      const confirm = !isConfigured(this.config) ? ('app' as const) : this.byConfirm ? ('login' as const) : undefined
      return { owner: LOCAL_OWNER, ...(confirm ? { confirm } : {}), ...(user && isConnected(user) ? { user } : {}) }
    }
    const user = session ? this.store.sessionUser(digest(session, this.config.secret)) : undefined
    return user && { owner: user.union_id, user }
  }

  logout(session: string | undefined) {
    if (this.local) this.store.deleteUsers()
    else if (session) this.store.deleteSession(digest(session, this.config.secret))
  }

  /**
   * 打开别人的文档前，确认这个人仍然可以使用飞书应用。会话有效期很长，不能只看有没有登录。
   * 令牌大约两小时过期一次，过期时要向飞书续期，已经离职或不在应用可用范围内的人会被拒绝。
   */
  async confirm({ user }: Viewer): Promise<void> {
    try {
      await this.accessToken(user?.open_id ?? '')
    } catch (err) {
      if (err instanceof AuthExpiredError) throw new AuthExpiredError('请重新登录飞书，确认你仍然可以使用这个服务')
      // 暂时连不上飞书时不拦，否则飞书出问题时所有分享都打不开
      console.error('[auth] 没能向飞书核对身份：', (err as Error).message)
    }
  }

  /** 取可用的访问令牌，临近过期时自动刷新 */
  async accessToken(openId: string): Promise<string> {
    const user = this.store.user(openId)
    if (!user) throw new AuthExpiredError()
    if (user.access_expires_at - REFRESH_AHEAD > Date.now()) {
      const token = decrypt(user.access_token, this.config.secret)
      if (token) return token
    }
    // refresh_token 只能使用一次，并发请求必须共用同一次刷新
    let job = this.refreshing.get(openId)
    if (!job) {
      job = this.refresh(user).finally(() => this.refreshing.delete(openId))
      this.refreshing.set(openId, job)
    }
    return job
  }

  private async refresh(user: User): Promise<string> {
    const refreshToken = decrypt(user.refresh_token, this.config.secret)
    if (!refreshToken || user.refresh_expires_at <= Date.now()) throw new AuthExpiredError()
    const token = await this.requestToken({ grant_type: 'refresh_token', refresh_token: refreshToken })
    this.store.saveUser({ ...user, ...this.seal(token) })
    return token.access_token!
  }

  private seal(token: TokenResponse) {
    const now = Date.now()
    return {
      access_token: encrypt(token.access_token!, this.config.secret),
      access_expires_at: now + (token.expires_in ?? 0) * 1000,
      refresh_token: token.refresh_token ? encrypt(token.refresh_token, this.config.secret) : '',
      refresh_expires_at: token.refresh_token ? now + (token.refresh_token_expires_in ?? 0) * 1000 : 0,
    }
  }

  private async requestToken(params: Record<string, string>): Promise<TokenResponse> {
    const res = await fetch(`${this.config.accountsBase}/oauth/v3/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.config.appId, client_secret: this.config.appSecret, ...params }),
      signal: AbortSignal.timeout(15_000),
    })
    const body = (await res.json().catch(() => ({}))) as TokenResponse
    if (res.ok && body.access_token) return body
    const detail = body.error_description ?? `HTTP ${res.status}`
    if (res.status >= 500) throw new Error(`飞书登录服务暂时不可用：${detail}`)
    throw new AuthExpiredError(`飞书登录失败：${detail}`)
  }
}

function prune(map: Map<string, { expires: number }>) {
  for (const [key, value] of map) if (value.expires <= Date.now()) map.delete(key)
}
