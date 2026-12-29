import { setTimeout as sleep } from 'node:timers/promises'

export class FeishuError extends Error {
  readonly code: number
  readonly status: number
  constructor(message: string, code: number, status = 0) {
    super(message)
    this.name = 'FeishuError'
    this.code = code
    this.status = status
  }
  /** 应用或这次登录没有需要的权限 */
  get scopeMissing() {
    return SCOPE_MISSING.has(this.code)
  }
  /** 正文里引用的飞书文档找不到。官方文档没有写，来自对真实接口的测试：只要有一处，整个请求都不会写入 */
  get citationMissing() {
    return this.code === 4000515
  }
}

/** 登录态失效，需要用户重新授权 */
export class AuthExpiredError extends Error {
  constructor(message = '登录已过期，请重新登录') {
    super(message)
    this.name = 'AuthExpiredError'
  }
}

/** 限流、素材服务要求重试、多维表格写冲突与数据未就绪 */
const RETRYABLE = new Set([99991400, 1061045, 1254291, 1254607])
const TOKEN_INVALID = new Set([99991663, 99991668, 99991671, 99991677])
const SCOPE_MISSING = new Set([99991672, 99991679])
const MAX_ATTEMPTS = 5

/** 每类接口的最小调用间隔（毫秒），按官方频控留出余量 */
const INTERVALS: Record<string, number> = {
  docx: 360, // 编辑类接口 3 次/秒
  medias: 250, // 5 次/秒
  board: 250, // 画板语法解析 5 次/秒
  bitable: 120, // 字段接口 10 次/秒
  default: 60,
}

/** 频控按应用计算，因此整个进程共用一组限流器 */
export class RateLimiter {
  private readonly next = new Map<string, number>()
  readonly scale: number

  /** scale 只在测试里调小 */
  constructor(scale = 1) {
    this.scale = scale
  }

  async acquire(bucket: string) {
    const now = Date.now()
    const at = Math.max(now, this.next.get(bucket) ?? 0)
    this.next.set(bucket, at + (INTERVALS[bucket] ?? INTERVALS.default!) * this.scale)
    if (at > now) await sleep(at - now)
  }
}

const bucketOf = (path: string) => {
  if (path.includes('/medias/')) return 'medias'
  const service = path.split('/')[2] ?? ''
  return service in INTERVALS ? service : 'default'
}

type Query = Record<string, string | number | boolean | undefined>

/** 按接口类别限流，遇到临时错误时指数退避重试 */
async function withRetry<T>(limiter: RateLimiter, path: string, run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    await limiter.acquire(bucketOf(path))
    try {
      return await run()
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS || !isTransient(err)) throw err
      await sleep((2 ** attempt * 200 + Math.random() * 200) * limiter.scale)
    }
  }
}

/** 以用户身份访问飞书接口 */
export class FeishuHttp {
  private readonly base: string
  private readonly limiter: RateLimiter
  private readonly token: () => Promise<string>

  constructor(base: string, limiter: RateLimiter, token: () => Promise<string>) {
    this.base = base
    this.limiter = limiter
    this.token = token
  }

  async json<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, query: Query = {}, body?: unknown): Promise<T> {
    return withRetry(this.limiter, path, async () => {
      const payload = body === undefined ? undefined : JSON.stringify(body)
      return unwrap<T>(await this.send(method, path, query, payload, 'application/json; charset=utf-8', 60_000))
    })
  }

  async upload<T>(path: string, form: () => FormData): Promise<T> {
    return withRetry(this.limiter, path, async () => unwrap<T>(await this.send('POST', path, {}, form(), undefined, 300_000)))
  }

  private async send(method: string, path: string, query: Query, body: BodyInit | undefined, type: string | undefined, timeout: number) {
    const url = new URL(this.base + path)
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') url.searchParams.set(k, String(v))
    return fetch(url, {
      method,
      headers: { authorization: `Bearer ${await this.token()}`, ...(body !== undefined && type ? { 'content-type': type } : {}) },
      body,
      signal: AbortSignal.timeout(timeout),
    })
  }
}

function isTransient(err: unknown): boolean {
  if (err instanceof FeishuError) return RETRYABLE.has(err.code) || err.status === 429 || err.status >= 500
  if (err instanceof AuthExpiredError) return false
  // fetch 的网络错误是 TypeError，超时是 TimeoutError
  return err instanceof TypeError || (err as Error)?.name === 'TimeoutError'
}

async function unwrap<T>(res: Response): Promise<T> {
  const text = await res.text()
  let payload: { code?: number; msg?: string; data?: T }
  try {
    payload = JSON.parse(text)
  } catch {
    throw new FeishuError(`飞书接口返回了无法解析的内容（HTTP ${res.status}）`, 0, res.status)
  }
  const code = payload.code ?? 0
  if (code === 0 && res.ok) return (payload.data ?? {}) as T
  throw apiError(code, payload.msg || `HTTP ${res.status}`, res.status)
}

function apiError(code: number, message: string, status = 0): Error {
  if (TOKEN_INVALID.has(code)) return new AuthExpiredError()
  if (SCOPE_MISSING.has(code)) return new FeishuError(`缺少接口权限，开通后需要重新登录：${message}`, code, status)
  return new FeishuError(message, code, status)
}
