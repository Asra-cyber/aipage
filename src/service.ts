/** 安装和管理后台服务，以及连接飞书应用。安装由 deploy.sh 完成，日常用 npm run service -- <status|connect|restart|logs|uninstall>。后台常驻只支持 macOS（launchd） */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseEnv, promisify } from 'node:util'
import { isConfigured, isLocal, loadConfig, saveCredentials } from './config.ts'
import { FeishuApp } from './feishu/app.ts'
import { requestApp, waitForApp } from './feishu/connect.ts'
import { esc } from './lib/html.ts'

const run = promisify(execFile)
const HOME = process.env.AIPAGE_HOME ?? join(homedir(), '.aipage')
const ENV_FILE = join(HOME, 'server.env')
const LOG_FILE = join(HOME, 'server.log')
/** 装在别的目录时用不同的名字，互不影响 */
const LABEL = `com.aipage.server${process.env.AIPAGE_HOME ? `.${createHash('sha256').update(HOME).digest('hex').slice(0, 8)}` : ''}`
const PLIST = join(homedir(), 'Library/LaunchAgents', `${LABEL}.plist`)
const DOMAIN = `gui/${process.getuid?.() ?? 0}`

const PORT = process.env.PORT || '3780'
const DEFAULT_ENV = `# 服务配置，修改后在项目目录运行 npm run service -- restart
HOST=${process.env.HOST || '127.0.0.1'}
PORT=${PORT}
BASE_URL=${process.env.BASE_URL || `http://localhost:${PORT}`}
DATA_DIR=${join(HOME, 'data')}

# 飞书应用。留空即可，部署时会自动创建；也可以填写已有应用的凭证
FEISHU_APP_ID=
FEISHU_APP_SECRET=
`

const SERVER = join(import.meta.dirname, 'server.js')

const plist = () => {
  const args = [process.execPath, '--disable-warning=ExperimentalWarning', `--env-file=${ENV_FILE}`, SERVER]
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((s) => `    <string>${esc(s)}</string>`).join('\n')}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>${esc(LOG_FILE)}</string>
  <key>StandardErrorPath</key><string>${esc(LOG_FILE)}</string>
</dict>
</plist>
`
}

const baseUrl = () => parseEnv(readFileSync(ENV_FILE, 'utf8')).BASE_URL || 'http://localhost:3000'

const health = () =>
  fetch(`${baseUrl()}/api/v1/health`)
    .then((res) => res.json() as Promise<{ service: string; version: string; configured: boolean }>)
    .then((body) => (body.service === 'aipage' ? body : null))
    .catch(() => null)

const loaded = () => run('launchctl', ['print', `${DOMAIN}/${LABEL}`]).then(() => true, () => false)

async function stop() {
  if (!(await loaded())) return
  await run('launchctl', ['bootout', `${DOMAIN}/${LABEL}`]).catch(() => {})
  for (let i = 0; i < 50 && (await loaded()); i++) await sleep(100)
}

async function start() {
  await run('launchctl', ['bootstrap', DOMAIN, PLIST])
  for (let i = 0; i < 50; i++) {
    if (await health()) return
    await sleep(200)
  }
  throw new Error(`服务没有在 10 秒内就绪，查看日志：${LOG_FILE}`)
}

async function status() {
  const info = existsSync(ENV_FILE) ? await health() : null
  if (!info) {
    console.log(`未运行${existsSync(PLIST) ? '' : '，尚未安装'}`)
    process.exitCode = 1
    return
  }
  console.log(`运行中 ${baseUrl()}（${info.version}）${info.configured ? '' : '\n还没有连接飞书应用。需要转成飞书文档时，运行 npm run service -- connect，或在网页上点「登录飞书」'}`)
  console.log(`配置 ${ENV_FILE}\n日志 ${LOG_FILE}`)
}

function openBrowser(url: string) {
  if (process.env.AIPAGE_NO_BROWSER) return
  if (process.platform === 'darwin') execFile('open', [url], () => {})
  else if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) execFile('xdg-open', [url], () => {})
}

/** 创建飞书应用并开通权限，只需要在飞书里点一次确认。返回是否新连接了应用 */
async function connect(): Promise<boolean> {
  const config = loadConfig(parseEnv(readFileSync(ENV_FILE, 'utf8')))
  const app = new FeishuApp(config)
  const redirectUri = `${config.baseUrl}/auth/callback`
  const current = isConfigured(config) ? await app.status(redirectUri) : null
  const fresh = !current || current.rejected || current.missing.length > 0
  if (fresh) {
    if (config.secretFromEnv) throw new Error(`${ENV_FILE} 里的飞书应用${current?.rejected ? '凭证不正确' : `还没有开通：${current?.missing.map((c) => c.name).join('、')}`}。修改后重试，或清空 FEISHU_APP_SECRET 自动创建`)
    const grant = await requestApp(config)
    // 说清楚用的是哪个应用，免得改到不想动的那个
    console.log(config.appId
      ? `\n将给已有的飞书应用 ${config.appId} 补上权限。想新建应用，按 Ctrl+C，清空 ${ENV_FILE} 里的 FEISHU_APP_ID 再运行。`
      : '\n将创建一个新的飞书应用。')
    console.log(`在打开的飞书页面上点一次确认：\n${grant.url}\n`)
    openBrowser(grant.url)
    saveCredentials(config, await waitForApp(config, grant))
    app.forget()
    console.log(`已连接飞书应用 ${config.appId}`)
  } else console.log(`飞书应用 ${config.appId} 已经连接`)
  // 本机使用不需要回调地址；给多人使用时飞书没有开放自动登记，只能手动添加
  if (!isLocal(config) && !(await app.status(redirectUri)).redirectReady) {
    console.log(`\n还差一步：打开 ${app.safetyUrl()}，把这个地址添加到「重定向 URL」：\n${redirectUri}`)
  }
  return fresh
}

const COMMANDS: Record<string, () => Promise<void>> = {
  /** 只写配置，不安装后台服务 */
  async init() {
    if (existsSync(ENV_FILE)) return
    mkdirSync(HOME, { recursive: true, mode: 0o700 })
    writeFileSync(ENV_FILE, DEFAULT_ENV, { mode: 0o600 })
  },
  async install() {
    if (!existsSync(SERVER)) throw new Error('请运行 sh deploy.sh 安装')
    await COMMANDS.init!()
    mkdirSync(dirname(PLIST), { recursive: true })
    writeFileSync(PLIST, plist())
    await stop()
    await start()
    await status()
  },
  async restart() {
    if (!existsSync(PLIST)) throw new Error('服务还没有安装，先运行 npm run deploy')
    await stop()
    await start()
    await status()
  },
  status,
  async connect() {
    if (!existsSync(ENV_FILE)) throw new Error('服务还没有安装，先运行 sh deploy.sh')
    const fresh = await connect()
    if (!existsSync(PLIST)) return console.log('重启服务后生效')
    await stop()
    await start()
    // 趁热完成登录，之后就可以直接转成飞书文档
    if (fresh) openBrowser(`${baseUrl()}/login`)
  },
  async logs() {
    if (existsSync(LOG_FILE)) console.log(readFileSync(LOG_FILE, 'utf8').split('\n').slice(-51).join('\n'))
  },
  async uninstall() {
    await stop()
    rmSync(PLIST, { force: true })
    console.log(`已停止并移除后台服务。文档和配置仍保留在 ${HOME}`)
  },
}

const command = COMMANDS[process.argv[2] ?? '']
if (process.platform !== 'darwin' && !['init', 'connect', 'logs'].includes(process.argv[2] ?? '')) {
  console.error('后台服务只支持 macOS。其他系统请用 systemd 等工具托管 dist/server.js')
  process.exitCode = 1
} else if (!command) {
  console.error('用法：npm run service -- <status|connect|restart|logs|uninstall>')
  process.exitCode = 2
} else {
  await command().catch((err: Error) => {
    console.error(err.message)
    process.exitCode = 1
  })
}
