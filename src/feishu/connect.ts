/**
 * 在飞书页面上点一次确认，就能创建应用或完成授权，不需要去开发者后台。
 * 两种流程都遵循 OAuth 设备授权（RFC 8628）：先取得确认链接，再轮询结果。
 * 创建应用的参数与飞书官方 SDK 的 registerApp 一致。
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import type { TokenResponse } from '../auth.ts'
import { type Brand, type Config, PLATFORMS } from '../config.ts'
import { DEFAULT_SCOPES } from './app.ts'

export interface Grant {
  /** 用户要打开的确认页 */
  url: string
  deviceCode: string
  interval: number
  expires: number
}

export interface AppCredentials {
  appId: string
  appSecret: string
  brand: Brand
}

interface Reply extends TokenResponse {
  device_code?: string
  verification_uri?: string
  verification_uri_complete?: string
  interval?: number
  client_id?: string
  client_secret?: string
  user_info?: { tenant_brand?: string }
}

const REGISTRATION = '/oauth/v1/app/registration'
const TIMEOUT = 15_000

/** 除了写文档的权限，还需要能修改应用自己的配置，用来自动登记回调地址 */
const ADDONS = { preset: false, scopes: { tenant: ['application:application:patch'], user: DEFAULT_SCOPES } }

/** 还在等待确认时，接口也会返回 HTTP 400，所以不看状态码 */
async function post(url: string, params: Record<string, string>, headers: Record<string, string> = {}): Promise<Reply> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(TIMEOUT),
  })
  const body = (await res.json().catch(() => null)) as Reply | null
  if (!body) throw new Error(`飞书接口暂时不可用（HTTP ${res.status}）`)
  return body
}

function toGrant(reply: Reply): Grant {
  const url = reply.verification_uri_complete ?? reply.verification_uri
  if (!reply.device_code || !url) throw new Error(`飞书没有返回确认链接：${reply.error_description ?? reply.error ?? '未知原因'}`)
  return { url, deviceCode: reply.device_code, interval: (reply.interval || 5) * 1000, expires: Date.now() + (reply.expires_in || 600) * 1000 }
}

/** 轮询到有结果为止。网络波动时继续等，用户取消或链接过期时抛出错误 */
async function waitFor<T>(grant: Grant, scale: number, signal: AbortSignal | undefined, ask: () => Promise<Reply>, read: (reply: Reply) => T | null): Promise<T> {
  let { interval } = grant
  while (Date.now() < grant.expires) {
    // 服务在后台等待时不阻止进程退出；命令行没有 signal，要一直等到有结果
    await sleep(interval * scale, undefined, { signal, ref: !signal })
    const reply = await ask().catch(() => null)
    if (!reply) continue
    const result = read(reply)
    if (result) return result
    if (reply.error === 'access_denied') throw new Error('你在飞书里取消了操作')
    if (reply.error === 'expired_token' || reply.error === 'invalid_grant') break
    if (reply.error === 'slow_down') interval += 5000
    else if (reply.error && reply.error !== 'authorization_pending') throw new Error(`飞书返回错误：${reply.error_description ?? reply.error}`)
  }
  throw new Error('确认链接已过期，请重新打开')
}

/** 创建应用并预先填好需要的权限。已经有 App ID 时，改为给这个应用补上权限并取回凭证 */
export async function requestApp(config: Config): Promise<Grant> {
  const grant = toGrant(
    await post(config.accountsBase + REGISTRATION, { action: 'begin', archetype: 'PersonalAgent', auth_method: 'client_secret', request_user_info: 'open_id tenant_brand' }),
  )
  const url = new URL(grant.url)
  const params = {
    from: 'sdk', tp: 'sdk', source: 'aipage', name: 'aipage', desc: '把 aipage 里写好的内容转成飞书文档',
    addons: gzipSync(JSON.stringify(ADDONS)).toString('base64url'),
    ...(config.appId ? { clientID: config.appId } : {}),
  }
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return { ...grant, url: url.href }
}

export function waitForApp(config: Config, grant: Grant, signal?: AbortSignal): Promise<AppCredentials> {
  let { brand } = config
  const base = () => (brand === config.brand ? config.accountsBase : PLATFORMS[brand].accounts)
  return waitFor(
    grant, config.intervalScale, signal,
    () => post(base() + REGISTRATION, { action: 'poll', device_code: grant.deviceCode }),
    (reply) => {
      // 国际版账号的凭证要到国际版的域名上取
      if (reply.user_info?.tenant_brand === 'lark') brand = 'lark'
      return reply.client_id && reply.client_secret ? { appId: reply.client_id, appSecret: reply.client_secret, brand } : null
    },
  )
}

/** 不需要回调地址的登录方式 */
export async function requestLogin(config: Config, scopes: string[]): Promise<Grant> {
  const basic = Buffer.from(`${config.appId}:${config.appSecret}`).toString('base64')
  return toGrant(await post(`${config.accountsBase}/oauth/v1/device_authorization`, { client_id: config.appId, scope: scopes.join(' ') }, { authorization: `Basic ${basic}` }))
}

export const waitForLogin = (config: Config, grant: Grant, signal?: AbortSignal): Promise<TokenResponse> =>
  waitFor(
    grant, config.intervalScale, signal,
    () =>
      post(`${config.accountsBase}/oauth/v3/token`, {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: grant.deviceCode, client_id: config.appId, client_secret: config.appSecret,
      }),
    (reply) => (reply.access_token ? reply : null),
  )

export type Step = 'app' | 'login'

interface Attempt {
  step: Step
  grant: Promise<Grant>
  state: 'waiting' | 'ready' | 'failed'
  error: string
  stop: AbortController
}

/** 本机服务在后台等待确认结果，网页定时来问 */
export class Connector {
  private readonly config: Config
  private readonly onApp: (app: AppCredentials) => Promise<void>
  private readonly onLogin: (token: TokenResponse) => Promise<void>
  private current: Attempt | undefined

  constructor(config: Config, onApp: Connector['onApp'], onLogin: Connector['onLogin']) {
    this.config = config
    this.onApp = onApp
    this.onLogin = onLogin
  }

  /** 返回确认页地址。上一次还在等待时继续用原来的，重复点击不会产生多个应用 */
  async start(step: Step, scopes: string[] = []): Promise<string> {
    const { current } = this
    if (current?.step === step && current.state === 'waiting') return (await current.grant).url
    current?.stop.abort()
    const stop = new AbortController()
    const grant = step === 'app' ? requestApp(this.config) : requestLogin(this.config, scopes)
    const attempt: Attempt = { step, grant, state: 'waiting', error: '', stop }
    this.current = attempt
    const finish = async () => {
      const ready = await grant
      if (step === 'app') await this.onApp(await waitForApp(this.config, ready, stop.signal))
      else await this.onLogin(await waitForLogin(this.config, ready, stop.signal))
    }
    finish().then(
      () => (attempt.state = 'ready'),
      (err: Error) => Object.assign(attempt, { state: 'failed', error: err.message }),
    )
    return (await grant).url
  }

  status(): { step?: Step; state: Attempt['state'] | 'idle'; error?: string } {
    const { current } = this
    return current ? { step: current.step, state: current.state, ...(current.error ? { error: current.error } : {}) } : { state: 'idle' }
  }

  close() {
    this.current?.stop.abort()
  }
}
