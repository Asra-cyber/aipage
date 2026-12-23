/** 把服务安装为登录时自动启动的后台程序（macOS launchd）。安装由 npm run deploy 完成，日常用 npm run service -- <status|restart|logs|uninstall> */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseEnv, promisify } from 'node:util'
import { esc } from './lib/html.ts'

const run = promisify(execFile)
const HOME = process.env.AIPAGE_HOME ?? join(homedir(), '.aipage')
const ENV_FILE = join(HOME, 'server.env')
const LOG_FILE = join(HOME, 'server.log')
const LABEL = 'com.aipage.server'
const PLIST = join(homedir(), 'Library/LaunchAgents', `${LABEL}.plist`)
const DOMAIN = `gui/${process.getuid?.() ?? 0}`

const DEFAULT_ENV = `# 服务配置，修改后在项目目录运行 npm run service -- restart
PORT=3780
BASE_URL=http://localhost:3780
DATA_DIR=${join(HOME, 'data')}

# 飞书应用。App Secret 留空时，在网页上填写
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
  console.log(`运行中 ${baseUrl()}（${info.version}）${info.configured ? '' : '\n还没有连接飞书应用，需要转成飞书文档时，在网页上点「登录飞书」完成配置'}`)
  console.log(`配置 ${ENV_FILE}\n日志 ${LOG_FILE}`)
}

const COMMANDS: Record<string, () => Promise<void>> = {
  async install() {
    if (!existsSync(SERVER)) throw new Error('请运行 npm run deploy 安装')
    if (!existsSync(ENV_FILE)) {
      mkdirSync(HOME, { recursive: true, mode: 0o700 })
      writeFileSync(ENV_FILE, DEFAULT_ENV, { mode: 0o600 })
    }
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
if (process.platform !== 'darwin') {
  console.error('只支持 macOS。其他系统请用 systemd 等工具托管 dist/server.js')
  process.exitCode = 1
} else if (!command) {
  console.error('用法：npm run service -- <status|restart|logs|uninstall>')
  process.exitCode = 2
} else {
  await command().catch((err: Error) => {
    console.error(err.message)
    process.exitCode = 1
  })
}
