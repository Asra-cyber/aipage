import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const HOME = process.env.AIPAGE_HOME ?? join(homedir(), '.aipage')
const CONFIG_FILE = join(HOME, 'config.json')
export const DEFAULT_URL = 'http://localhost:3780'

/** 退出码是稳定约定，脚本可以据此判断结果 */
export const EXIT = { ok: 0, error: 1, usage: 2, auth: 3, invalid: 4, notFound: 5, publish: 6, unavailable: 7, timeout: 8 } as const

const EXIT_OF: Record<string, number> = {
  INVALID_ARGUMENT: EXIT.usage, FILE_TOO_LARGE: EXIT.usage, AUTH_REQUIRED: EXIT.auth, FEISHU_LOGIN_REQUIRED: EXIT.auth, NOT_CONFIGURED: EXIT.auth,
  FORBIDDEN: EXIT.auth, NEEDS_PERSON: EXIT.auth, MISSING_PERMISSION: EXIT.auth, HAS_PROBLEMS: EXIT.invalid, MISSING_FILES: EXIT.invalid, FREE_MODE: EXIT.invalid, NOT_OPEN: EXIT.invalid, NOT_FOUND: EXIT.notFound,
  CLOUD_CHANGED: EXIT.publish, PUBLISH_FAILED: EXIT.publish, SERVICE_UNAVAILABLE: EXIT.unavailable, TIMEOUT: EXIT.timeout,
}

export class CliError extends Error {
  readonly code: string
  readonly hint: string | undefined
  /** 服务随错误返回的数据，例如冲突的位置 */
  readonly detail: Record<string, unknown>
  constructor(code: string, message: string, hint?: string, detail: Record<string, unknown> = {}) {
    super(message)
    this.code = code
    this.hint = hint
    this.detail = detail
  }
  get exitCode() {
    return EXIT_OF[this.code] ?? EXIT.error
  }
}

interface Settings {
  url?: string
  /** 只发给 url 对应的服务 */
  token?: string
}

const readJson = (file: string): Settings => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Settings
  } catch {
    return {}
  }
}

export interface Health {
  service: string
  version: string
  /** 服务就在这台电脑上，不需要登录 */
  local: boolean
  configured: boolean
}

export class Client {
  readonly url: string
  private token: string | undefined

  constructor(url?: string) {
    const saved = readJson(CONFIG_FILE)
    this.url = (url ?? process.env.AIPAGE_URL ?? saved.url ?? DEFAULT_URL).replace(/\/+$/, '')
    this.token = process.env.AIPAGE_TOKEN ?? (saved.url === this.url ? saved.token : undefined)
  }

  saveToken(token: string | undefined) {
    this.token = token
    mkdirSync(HOME, { recursive: true, mode: 0o700 })
    writeFileSync(CONFIG_FILE, `${JSON.stringify({ url: this.url, token }, null, 2)}\n`, { mode: 0o600 })
  }

  async raw(method: string, path: string, body?: unknown): Promise<Response> {
    const binary = body instanceof Uint8Array
    try {
      return await fetch(`${this.url}/api/v1${path}`, {
        method,
        headers: {
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
          ...(body === undefined || binary ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : binary ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body),
      })
    } catch {
      throw new CliError('SERVICE_UNAVAILABLE', `连接不上服务 ${this.url}`, '确认网站已经启动，还没有部署时见 https://github.com/Asra-cyber/aipage；网站在其他地址时运行 aipage login --url <地址>')
    }
  }

  async request(method: string, path: string, body?: unknown): Promise<Response> {
    const res = await this.raw(method, path, body)
    if (res.ok) return res
    const { error } = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string; hint?: string; [key: string]: unknown } }
    if (error?.code === 'AUTH_REQUIRED') throw new CliError('AUTH_REQUIRED', error.message, '运行 aipage login')
    const { code, message, hint, ...detail } = error ?? { code: 'INTERNAL', message: `服务返回 HTTP ${res.status}` }
    throw new CliError(code, message, hint, detail)
  }

  async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    return (await this.request(method, path, body)).json() as Promise<T>
  }

  async health(): Promise<Health> {
    const res = await this.raw('GET', '/health')
    const health = (await res.json().catch(() => ({}))) as Partial<Health>
    if (health.service !== 'aipage') throw new CliError('SERVICE_UNAVAILABLE', `${this.url} 上运行的不是 aipage 服务`)
    return health as Health
  }
}
