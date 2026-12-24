import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { decrypt, encrypt } from './lib/crypto.ts'
import { type Share, SHARES } from './sharing.ts'

export interface Config {
  host: string
  port: number
  /** 对外访问地址，用于拼接 OAuth 回调与校验请求来源 */
  baseUrl: string
  dataDir: string
  /** 飞书应用凭证。为空时，第一次登录会引导创建应用 */
  appId: string
  appSecret: string
  /** 密钥由环境变量指定，不能在网页上修改 */
  secretFromEnv: boolean
  brand: Brand
  /** 开放平台 API 域名 */
  openBase: string
  /** 授权与令牌域名 */
  accountsBase: string
  /** 32 字节密钥：加密令牌、派生会话摘要 */
  secret: Buffer
  timeZone: string
  /** 用户第一次打开时放入示例文档 */
  samples: boolean
  /** 管理员允许文档最多分享到哪一档。调低后，已经分享的也按这个限制 */
  shareLimit: Share
  /** 飞书接口调用间隔的倍数，正常为 1，测试时调小 */
  intervalScale: number
}

export const PLATFORMS = {
  feishu: { open: 'https://open.feishu.cn', accounts: 'https://accounts.feishu.cn' },
  lark: { open: 'https://open.larksuite.com', accounts: 'https://accounts.larksuite.com' },
} as const

export type Brand = keyof typeof PLATFORMS

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT || 3000)
  const dataDir = resolve(env.DATA_DIR || 'data')
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const secret = loadSecret(env.APP_SECRET_KEY, dataDir)
  const app = loadApp(env, dataDir, secret)
  const platform = PLATFORMS[app.brand]
  return {
    host: env.HOST || '127.0.0.1',
    port,
    baseUrl: (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
    dataDir,
    ...app,
    secretFromEnv: Boolean(env.FEISHU_APP_SECRET),
    openBase: (env.FEISHU_OPEN_BASE || platform.open).replace(/\/+$/, ''),
    accountsBase: (env.FEISHU_ACCOUNTS_BASE || platform.accounts).replace(/\/+$/, ''),
    secret,
    timeZone: env.TIME_ZONE || 'Asia/Shanghai',
    samples: env.SAMPLE_DOCS !== 'off',
    shareLimit: loadShareLimit(env.SHARE_LIMIT),
    intervalScale: Number(env.FEISHU_INTERVAL_SCALE ?? 1),
  }
}

function loadShareLimit(value: string | undefined): Share {
  const share = SHARES.find((s) => s === (value || 'public'))
  if (!share) throw new Error(`SHARE_LIMIT 不能是「${value}」，可选 ${SHARES.join('、')}`)
  return share
}

export const isConfigured = (config: Config) => Boolean(config.appId && config.appSecret)

const isLoopback = (host: string) => ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host)

/** 只有这台电脑能访问的服务：不登录就能写作，飞书账号只在转成飞书文档时使用 */
export const isLocal = (config: Config) => isLoopback(config.host) && isLoopback(new URL(config.baseUrl).hostname)

/** 只有本机服务才能在网页上连接应用，避免公网上的实例被别人抢先绑定 */
export const canSetupInBrowser = (config: Config) => !config.secretFromEnv && isLocal(config)

/** 本机服务只接受用本机地址发来的请求，防止恶意网站把自己的域名解析到本机来读取内容 */
export const isTrustedHost = (config: Config, host: string | undefined) =>
  !isLocal(config) || isLoopback((host ?? '').replace(/:\d+$/, ''))

/** 用 127.0.0.1 打开时，返回应该改用的地址。登录回调和 Cookie 都绑定在 baseUrl 的域名上 */
export function canonicalUrl(config: Config, url: URL): string | null {
  const base = new URL(config.baseUrl)
  const isAlias = url.hostname !== base.hostname && isLoopback(url.hostname) && isLoopback(base.hostname)
  return isAlias ? config.baseUrl + url.pathname + url.search : null
}

const credentialsFile = (dataDir: string) => join(dataDir, 'feishu-app.json')

/** 环境变量里有 App Secret 时以它为准，否则用连接应用时加密保存的凭证 */
function loadApp(env: NodeJS.ProcessEnv, dataDir: string, key: Buffer): { appId: string; appSecret: string; brand: Brand } {
  const file = credentialsFile(dataDir)
  const { FEISHU_APP_ID: appId = '', FEISHU_APP_SECRET: appSecret = '' } = env
  const saved = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { app_id: string; app_secret: string; brand?: Brand }) : undefined
  const brand = env.FEISHU_BRAND ? (env.FEISHU_BRAND === 'lark' ? 'lark' : 'feishu') : (saved?.brand ?? 'feishu')
  if (appSecret || !saved) return { appId, appSecret, brand }
  return { appId: saved.app_id, appSecret: decrypt(saved.app_secret, key) ?? '', brand }
}

export function saveCredentials(config: Config, app: { appId: string; appSecret: string; brand?: Brand }) {
  const { appId, appSecret, brand = config.brand } = app
  const content = { app_id: appId, app_secret: encrypt(appSecret, config.secret), brand }
  writeFileSync(credentialsFile(config.dataDir), `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 })
  Object.assign(config, { appId, appSecret })
  if (brand !== config.brand) Object.assign(config, { brand, openBase: PLATFORMS[brand].open, accountsBase: PLATFORMS[brand].accounts })
}

/** 未显式配置密钥时，首次启动生成一份并保存在数据目录（仅本用户可读） */
function loadSecret(fromEnv: string | undefined, dataDir: string): Buffer {
  if (fromEnv) {
    const key = Buffer.from(fromEnv, 'hex')
    if (key.length !== 32) throw new Error('APP_SECRET_KEY 必须是 64 位十六进制字符串（openssl rand -hex 32）')
    return key
  }
  const file = join(dataDir, 'secret.key')
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 })
  return Buffer.from(readFileSync(file, 'utf8').trim(), 'hex')
}
