import type { Config } from '../config.ts'

/** 写飞书文档用到的能力，以及满足它的权限。任意一组全部开通即可 */
export interface Capability {
  name: string
  anyOf: string[][]
  /** 没有开通也不影响登录和发布，用到时才提示 */
  optional?: boolean
}

/**
 * 每项能力的第一组是细分权限：一键创建的应用只能申请这种，docx:document 这类大权限会被拒绝。
 * 在开发者后台创建的应用可能已经开通了大权限，也认。
 */
export const CAPABILITIES: Capability[] = [
  { name: '保持登录', anyOf: [['offline_access']] },
  { name: '创建和编辑飞书文档', anyOf: [['docx:document:create', 'docx:document:write_only', 'docx:document:readonly'], ['docx:document']] },
  { name: '上传图片和附件', anyOf: [['docs:document.media:upload'], ['drive:drive']] },
  { name: '画板', anyOf: [['board:whiteboard:node:create']] },
  {
    name: '电子表格',
    anyOf: [
      ['sheets:spreadsheet:create', 'sheets:spreadsheet:read', 'sheets:spreadsheet:write_only', 'sheets:spreadsheet.meta:read', 'sheets:spreadsheet.meta:write_only'],
      ['sheets:spreadsheet'],
      ['drive:drive'],
    ],
  },
  {
    name: '多维表格',
    anyOf: [
      ['base:field:read', 'base:field:create', 'base:field:update', 'base:field:delete', 'base:record:retrieve', 'base:record:create', 'base:record:delete'],
      ['bitable:app'],
    ],
  },
  { name: '获取飞书文档链接', anyOf: [['drive:drive.metadata:readonly'], ['drive:drive']] },
  { name: '读取飞书文档的评论', anyOf: [['docs:document.comment:read'], ['docs:doc:readonly'], ['docs:doc'], ['drive:drive:readonly'], ['drive:drive']], optional: true },
]

/** 每项能力的首选权限，用于配置说明 */
export const DEFAULT_SCOPES = CAPABILITIES.flatMap((c) => c.anyOf[0]!)

/** 读不到应用开通了哪些权限时，只申请必需的 */
const REQUIRED_SCOPES = CAPABILITIES.filter((c) => !c.optional).flatMap((c) => c.anyOf[0]!)

/** 只申请应用已开通的权限：授权页的 scope 里只要有一个没开通，飞书就会拒绝整个登录（20027） */
export function selectScopes(granted: Set<string>): { scopes: string[]; missing: Capability[]; without: Capability[] } {
  const scopes = new Set<string>()
  const missing: Capability[] = []
  const without: Capability[] = []
  for (const capability of CAPABILITIES) {
    const match = capability.anyOf.find((group) => group.every((s) => granted.has(s)))
    if (match) for (const s of match) scopes.add(s)
    else (capability.optional ? without : missing).push(capability)
  }
  return { scopes: [...scopes], missing, without }
}

export interface AppStatus {
  scopes: string[]
  missing: Capability[]
  /** 没有开通的可选能力 */
  without: Capability[]
  /** 重定向 URL 是否已在开发者后台登记 */
  redirectReady: boolean
  /** 无法读取应用信息的原因 */
  problem: string
  /** 飞书拒绝了 App ID 或 App Secret，需要重新填写 */
  rejected: boolean
}

export class CredentialsError extends Error {}

const TIMEOUT = 8000
const CACHE_MS = 15_000
const NOT_INSTALLED = 212100

/** 以应用身份读取应用自身的配置，不涉及任何用户数据 */
export class FeishuApp {
  private readonly config: Config
  private cached: { at: number; status: Promise<AppStatus> } | undefined

  constructor(config: Config) {
    this.config = config
  }

  /** 用凭证换取应用令牌。凭证不正确时抛出 CredentialsError */
  async tenantToken(appId: string, appSecret: string): Promise<string> {
    const res = await fetch(`${this.config.openBase}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
      signal: AbortSignal.timeout(TIMEOUT),
    })
    const body = (await res.json().catch(() => ({}))) as { tenant_access_token?: string; code?: number; msg?: string }
    if (body.code) throw new CredentialsError(`飞书没有接受这组 App ID 和 App Secret（${body.msg}）`)
    if (!body.tenant_access_token) throw new Error(`飞书接口暂时不可用（HTTP ${res.status}）`)
    return body.tenant_access_token
  }

  status(redirectUri: string): Promise<AppStatus> {
    if (!this.cached || Date.now() - this.cached.at > CACHE_MS) {
      this.cached = { at: Date.now(), status: this.inspect(redirectUri) }
    }
    return this.cached.status
  }

  forget() {
    this.cached = undefined
  }

  /** 在开发者后台直接定位到这些权限的链接 */
  permissionUrl(missing: Capability[]): string {
    const scopes = missing.flatMap((c) => c.anyOf[0]!).join(',')
    return `${this.config.openBase}/app/${this.config.appId}/auth?q=${encodeURIComponent(scopes)}&op_from=openapi&token_type=user`
  }

  safetyUrl(): string {
    return `${this.config.openBase}/app/${this.config.appId}/safe`
  }

  /** 查不到时按全部开通处理，由飞书授权页给出最终结果 */
  private async inspect(redirectUri: string): Promise<AppStatus> {
    const [permissions, redirectReady] = await Promise.all([
      this.grantedScopes().then(
        (granted) => ({ ...selectScopes(granted), problem: '', rejected: false }),
        (err: Error) => ({ scopes: REQUIRED_SCOPES, missing: [], without: [], problem: err.message, rejected: err instanceof CredentialsError }),
      ),
      this.redirectReady(redirectUri).catch(() => true),
    ])
    return { ...permissions, redirectReady }
  }

  private async grantedScopes(): Promise<Set<string>> {
    const token = await this.tenantToken(this.config.appId, this.config.appSecret)
    const res = await fetch(`${this.config.openBase}/open-apis/application/v6/scopes`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TIMEOUT),
    })
    const body = (await res.json()) as {
      code: number
      msg: string
      data?: { scopes?: { scope_name: string; grant_status: number; scope_type?: string }[] }
    }
    if (body.code === NOT_INSTALLED) throw new Error('应用还没有发布，请在开发者后台创建版本并发布')
    if (body.code) throw new Error(`读取应用权限失败：${body.msg}`)
    const granted = (body.data?.scopes ?? []).filter((s) => s.grant_status === 1 && (s.scope_type ?? 'user') === 'user')
    return new Set(granted.map((s) => s.scope_name))
  }

  /** 重定向 URL 没有登记时，授权页会直接返回 20029 错误页 */
  private async redirectReady(redirectUri: string): Promise<boolean> {
    const query = new URLSearchParams({ client_id: this.config.appId, response_type: 'code', redirect_uri: redirectUri })
    const res = await fetch(`${this.config.accountsBase}/open-apis/authen/v1/authorize?${query}`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT),
    })
    return res.status !== 200 || !(await res.text()).includes('20029')
  }
}
