import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { createApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { Store } from '../src/db.ts'
import { CLIENT, mockFeishu, type MockOptions, type MockUser } from './mock-feishu.ts'

export const LOCAL = 'http://localhost:3780'
export const HOSTED = 'http://platform.test'

export const page = (body: string, head = '<title>测试</title>') => `<!DOCTYPE html><html><head>${head}</head><body>${body}</body></html>`

const listen = (fetch: (req: Request) => Response | Promise<Response>) =>
  new Promise<{ close: () => void; port: number }>((done) => {
    const server = serve({ fetch, hostname: '127.0.0.1', port: 0 }, (info) => done({ close: () => server.close(), port: info.port }))
  })

export interface CliResult {
  code: number
  stdout: string
  stderr: string
  json: any
  error: { code: string; message: string; hint?: string }
}

const CLI = join(import.meta.dirname, '../src/cli/index.ts')

/** 启动一套独立的模拟飞书和本服务。默认是本机模式，BASE_URL 设为 HOSTED 时是需要登录的部署模式 */
export async function setup(options: MockOptions = {}, env: Record<string, string> = {}) {
  const mock = mockFeishu(options)
  const feishu = await listen(mock.app.fetch)
  const home = mkdtempSync(join(tmpdir(), 'aipage-'))
  let app: ReturnType<typeof createApp> | undefined
  const platform = await listen((req) => app!.fetch(req))
  const base = env.BASE_URL ?? `http://localhost:${platform.port}`
  const config = loadConfig({
    BASE_URL: base, DATA_DIR: join(home, 'data'), FEISHU_APP_ID: CLIENT.id, FEISHU_APP_SECRET: CLIENT.secret,
    FEISHU_OPEN_BASE: `http://127.0.0.1:${feishu.port}`, FEISHU_ACCOUNTS_BASE: `http://127.0.0.1:${feishu.port}`, FEISHU_INTERVAL_SCALE: '0.01', SAMPLE_DOCS: 'off', ...env,
  })
  const store = new Store(join(config.dataDir, 'library.db'))
  app = createApp(config, store)

  /** 带 Cookie 的浏览器。每个都是独立的一份，用来模拟不同的人 */
  const browser = () => {
    const jar = new Map<string, string>()
    const request = async (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers)
      if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '))
      if (init.method && !headers.has('origin')) headers.set('origin', base)
      if (!headers.has('host')) headers.set('host', new URL(base).host)
      const res = await app!.request(base + path, { ...init, headers })
      for (const line of res.headers.getSetCookie()) {
        const [, name, value] = line.match(/^([^=]+)=([^;]*)/)!
        if (value) jar.set(name!, value)
        else jar.delete(name!)
      }
      return res
    }
    const login = async (next = '/', user?: MockUser) => {
      if (user) mock.signIn(user)
      const start = await request(`/auth/login?next=${encodeURIComponent(next)}`)
      const consent = await fetch(start.headers.get('location')!, { redirect: 'manual' })
      const back = new URL(consent.headers.get('location')!)
      return request(back.pathname + back.search)
    }
    const api = async (method: string, path: string, body?: unknown, init: RequestInit = {}) => {
      const res = await request(`/api/v1${path}`, { ...init, method, body: body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : body === undefined ? undefined : JSON.stringify(body) })
      const text = await res.text()
      let json: any
      try {
        json = JSON.parse(text)
      } catch {
        // 不是 JSON 的响应用 text 检查
      }
      return { status: res.status, headers: res.headers, text, json, error: json?.error }
    }
    return { jar, request, login, api }
  }
  const { jar, request, login, api } = browser()

  /** 转成飞书文档并等待结束 */
  const publish = async (id: string, options: object = {}) => {
    const started = await api('POST', `/documents/${id}/publish`, options)
    if (started.status !== 200) return started
    for (let i = 0; i < 400; i++) {
      const now = await api('GET', `/documents/${id}`)
      if (now.json.cloud.state !== 'publishing') return now
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('转换超时')
  }

  const cli = (args: string[], stdin?: string) =>
    new Promise<CliResult>((done) => {
      const child = execFile(process.execPath, [CLI, ...args], { cwd: home, env: { ...process.env, AIPAGE_HOME: home, AIPAGE_URL: `http://127.0.0.1:${platform.port}` }, maxBuffer: 64e6 }, (err, stdout, stderr) => {
        const parse = (s: string) => {
          try {
            return JSON.parse(s)
          } catch {
            return undefined
          }
        }
        done({ code: err ? Number(err.code) : 0, stdout, stderr, json: parse(stdout), error: parse(stderr)?.error })
      })
      child.stdin!.end(stdin ?? '')
    })

  return {
    app, mock, config, store, jar, base, home, browser, request, login, api, publish, cli,
    url: `http://127.0.0.1:${platform.port}`,
    close() {
      feishu.close()
      platform.close()
      store.close()
      rmSync(home, { recursive: true, force: true })
    },
  }
}
