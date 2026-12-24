import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { CliError } from './client.ts'

const MAC = ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser', 'Google Chrome Canary']
const LINUX = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser']
const WINDOWS = ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe']

/** 用电脑上已经装好的浏览器，不另外下载 */
export function findBrowser(): string {
  const { env, platform } = process
  if (env.AIPAGE_BROWSER) {
    if (existsSync(env.AIPAGE_BROWSER)) return env.AIPAGE_BROWSER
    throw new CliError('NO_BROWSER', `找不到 AIPAGE_BROWSER 指定的浏览器：${env.AIPAGE_BROWSER}`)
  }
  const places = platform === 'darwin'
    ? ['/Applications', join(homedir(), 'Applications')].flatMap((dir) => MAC.map((name) => join(dir, `${name}.app/Contents/MacOS/${name}`)))
    : platform === 'win32'
      ? [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].flatMap((dir) => (dir ? WINDOWS.map((name) => join(dir, name)) : []))
      : (env.PATH ?? '').split(delimiter).flatMap((dir) => LINUX.map((name) => join(dir, name)))
  const found = places.find((path) => existsSync(path))
  if (found) return found
  throw new CliError('NO_BROWSER', '这台电脑上没有找到 Chrome、Edge 或 Chromium，不能截图', '安装其中一个，或用环境变量 AIPAGE_BROWSER 写明程序路径。其他命令不受影响')
}

type Reply = Record<string, any>

export interface Page {
  send: (method: string, params?: object) => Promise<Reply>
  run: <T>(script: string) => Promise<T>
  /** 网页脚本里没有处理的错误 */
  errors: string[]
  size: (width: number, height: number) => Promise<void>
}

/** 在后台打开一个网页，用完即关。通过管道和浏览器通信，不占用端口，也不碰用户平时用的浏览器数据 */
export async function withPage<T>(url: string, options: { width: number; height: number; dark: boolean }, use: (page: Page) => Promise<T>): Promise<T> {
  const program = findBrowser()
  const profile = mkdtempSync(join(tmpdir(), 'aipage-browser-'))
  const child = spawn(program, [
    '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-gpu', '--hide-scrollbars', '--mute-audio',
    // 不更新组件、不同步，也不读系统钥匙串，启动更快，不会弹出授权
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps', '--password-store=basic', '--use-mock-keychain',
    // 以 root 运行时（容器里）沙盒无法启动
    ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  const [input, output] = [child.stdio[3] as Writable, child.stdio[4] as Readable]
  const waiting = new Map<number, { done: (value: Reply) => void; fail: (err: Error) => void }>()
  const listeners: ((method: string, params: Reply) => void)[] = []
  const closed = (reason: string) => {
    for (const { fail } of waiting.values()) fail(new CliError('BROWSER_FAILED', reason))
    waiting.clear()
  }
  child.on('error', (err) => closed(`浏览器没有启动：${err.message}`))
  child.on('exit', () => closed('浏览器意外退出'))
  input.on('error', () => {})

  let buffer = ''
  output.setEncoding('utf8')
  output.on('data', (chunk: string) => {
    buffer += chunk
    for (let end = buffer.indexOf('\0'); end >= 0; end = buffer.indexOf('\0')) {
      const message = JSON.parse(buffer.slice(0, end)) as Reply
      buffer = buffer.slice(end + 1)
      const call = waiting.get(message.id)
      if (call) {
        waiting.delete(message.id)
        if (message.error) call.fail(new CliError('BROWSER_FAILED', `浏览器返回错误：${message.error.message}`))
        else call.done(message.result)
      } else if (message.method) for (const listen of listeners) listen(message.method, message.params)
    }
  })
  let serial = 0
  const post = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<Reply>((done, fail) => {
      const id = ++serial
      waiting.set(id, { done, fail })
      input.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`)
    })

  const timer = setTimeout(() => {
    closed('网页加载太久')
    child.kill('SIGKILL')
  }, 60_000)
  try {
    const { targetId } = await post('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await post('Target.attachToTarget', { targetId, flatten: true })
    const send = (method: string, params?: object) => post(method, params, sessionId as string)
    const errors: string[] = []
    let loaded = () => {}
    const load = new Promise<void>((done) => (loaded = done))
    listeners.push((method, params) => {
      if (method === 'Page.loadEventFired') loaded()
      if (method === 'Runtime.exceptionThrown') errors.push(String(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text).split('\n')[0]!)
    })
    await Promise.all([send('Page.enable'), send('Runtime.enable')])
    const size = async (width: number, height: number) => void (await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 }))
    await size(options.width, options.height)
    // 关掉动画，截到的是最终样子
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: options.dark ? 'dark' : 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }] })
    await send('Page.navigate', { url })
    // 引用的外部资源可能一直打不开，等一会儿就继续
    await Promise.race([load, sleep(15_000, undefined, { ref: false })])
    const run = async <R>(script: string): Promise<R> => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: script, awaitPromise: true, returnByValue: true })
      if (exceptionDetails) throw new CliError('BROWSER_FAILED', `检查排版时出错：${exceptionDetails.exception?.description ?? exceptionDetails.text}`)
      return result.value as R
    }
    return await use({ send, run, errors, size })
  } finally {
    clearTimeout(timer)
    waiting.clear()
    const gone = new Promise((done) => child.once('exit', done))
    child.kill()
    await Promise.race([gone, sleep(2000)])
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
