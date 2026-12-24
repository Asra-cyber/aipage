/** 安装和管理后台服务，以及连接飞书应用。安装由 deploy.sh 完成，日常用 ~/.aipage/service <status|update|connect|adopt|restart|logs|uninstall> */
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseEnv } from 'node:util'
import { isConfigured, isLocal, loadConfig, saveCredentials } from './config.ts'
import { type Daemon, daemonFor } from './daemon.ts'
import { FeishuApp } from './feishu/app.ts'
import { requestApp, waitForApp } from './feishu/connect.ts'
import { VERSION } from './version.ts'

const HOME = process.env.AIPAGE_HOME ?? join(homedir(), '.aipage')
const ENV_FILE = join(HOME, 'server.env')
const LOG_FILE = join(HOME, 'server.log')

const PORT = process.env.PORT || '3780'
const DEFAULT_ENV = `# 服务配置，修改后运行 ${HOME}/service restart
HOST=${process.env.HOST || '127.0.0.1'}
PORT=${PORT}
BASE_URL=${process.env.BASE_URL || `http://localhost:${PORT}`}
DATA_DIR=${join(HOME, 'data')}

# 飞书应用。留空即可，部署时会自动创建；也可以填写已有应用的凭证
FEISHU_APP_ID=
FEISHU_APP_SECRET=
`

const SERVER = join(import.meta.dirname, 'server.js')

const ARGS = [process.execPath, '--disable-warning=ExperimentalWarning', `--env-file=${ENV_FILE}`, SERVER]
const daemon = await daemonFor({ suffix: process.env.AIPAGE_HOME ? createHash('sha256').update(HOME).digest('hex').slice(0, 8) : '', args: ARGS, logFile: LOG_FILE })

const settings = () => parseEnv(readFileSync(ENV_FILE, 'utf8'))
const baseUrl = () => settings().BASE_URL || 'http://localhost:3000'
/** 直接访问本机端口。对外网址可能还没有配好域名和证书 */
const localUrl = () => {
  const { HOST = '', PORT = '3000' } = settings()
  return `http://${['', '0.0.0.0', '::', 'localhost'].includes(HOST) ? '127.0.0.1' : HOST}:${PORT}`
}

const health = () =>
  fetch(`${localUrl()}/api/v1/health`, { signal: AbortSignal.timeout(3000) })
    .then((res) => res.json() as Promise<{ service: string; version: string; configured: boolean }>)
    .then((body) => (body.service === 'aipage' ? body : null))
    .catch(() => null)

async function start(service: Daemon) {
  await service.start()
  for (let i = 0; i < 50; i++) {
    if (await health()) return
    await sleep(200)
  }
  throw new Error(`服务没有在 10 秒内就绪，查看日志：${LOG_FILE}`)
}

async function status() {
  const info = existsSync(ENV_FILE) ? await health() : null
  if (!info) {
    console.log(`未运行${daemon?.installed() === false ? '，尚未安装' : ''}`)
    process.exitCode = 1
    return
  }
  console.log(`运行中 ${baseUrl()}（${info.version}）${info.configured ? '' : '\n还没有连接飞书应用。需要转成飞书文档时，在网页上点「登录飞书」'}`)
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

const REPO = 'Asra-cyber/aipage'

/** 和安装时一样用 curl 访问 GitHub，这样用户设置的代理也会生效 */
const latestVersion = () =>
  new Promise<string>((done, fail) => {
    execFile('curl', ['-fsSLI', '--connect-timeout', '10', '--max-time', '20', '--retry', '2', '-o', '/dev/null', '-w', '%{url_effective}', `https://github.com/${REPO}/releases/latest`], (err, stdout) => {
      const version = stdout?.match(/\/tag\/v([\w.-]+)$/)?.[1]
      if (err || !version) fail(new Error('查询不到最新版本，请检查能否访问 github.com 后重试'))
      else done(version)
    })
  })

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
    if (!daemon) {
      console.log(`这个系统没有可用的后台服务管理（macOS 用 launchd，Linux 用 systemd），用下面的命令启动：\n${ARGS.map((a) => (/[^\w@%+=:,./-]/.test(a) ? `'${a.replaceAll("'", `'\\''`)}'` : a)).join(' ')}`)
      return
    }
    await daemon.stop()
    await daemon.install()
    await start(daemon)
    await status()
  },
  /** 重新运行安装脚本来更新，文档、配置和飞书应用都会保留 */
  async update() {
    const latest = await latestVersion()
    if (latest === VERSION) return console.log(`已经是最新版本 ${VERSION}`)
    console.log(`从 ${VERSION} 更新到 ${latest}`)
    const script = `set -e; script=$(curl -fsSL --connect-timeout 10 --max-time 30 --retry 2 https://raw.githubusercontent.com/${REPO}/v${latest}/deploy.sh); printf '%s\\n' "$script" | sh`
    // 不在项目目录里运行，否则安装脚本会改为安装当前代码
    const child = spawn('sh', ['-c', script], { cwd: HOME, stdio: 'inherit', env: { ...process.env, AIPAGE_SKIP_FEISHU: '1' } })
    process.exitCode = await new Promise<number>((done) => child.on('close', (code) => done(code ?? 1)))
    if (process.exitCode) console.error('更新没有完成，原来的版本不受影响，可以稍后重试')
  },
  async restart() {
    if (!daemon?.installed()) throw new Error('后台服务还没有安装，先运行部署脚本')
    await daemon.stop()
    await start(daemon)
    await status()
  },
  status,
  async connect() {
    if (!existsSync(ENV_FILE)) throw new Error('服务还没有安装，先运行 sh deploy.sh')
    const fresh = await connect()
    if (!daemon?.installed()) return console.log('重启服务后生效')
    await daemon.stop()
    await start(daemon)
    // 趁热完成登录，之后就可以直接转成飞书文档
    if (fresh) openBrowser(`${baseUrl()}/login`)
  },
  /** 把本机使用时写的文档转给一个飞书账号。改成给多人使用后，文档有了归属才看得到 */
  async adopt() {
    if (!existsSync(ENV_FILE)) throw new Error('服务还没有安装，先运行 sh deploy.sh')
    const config = loadConfig(settings())
    if (isLocal(config)) return console.log('现在是本机使用，文档都能看到，不需要转。改成给多人使用之后再运行')
    // 读数据库时 Node 会提示 SQLite 是实验功能，与使用无关
    process.removeAllListeners('warning')
    const [{ Store }, { LOCAL_OWNER }] = await Promise.all([import('./db.ts'), import('./auth.ts')])
    const store = new Store(join(config.dataDir, 'library.db'))
    try {
      const count = store.docs(LOCAL_OWNER).length
      if (!count) return console.log('没有需要转的文档')
      const people = store.people()
      const person = people[Number(process.argv[3]) - 1]
      if (person) return console.log(`已把 ${store.transfer(LOCAL_OWNER, person.id)} 篇文档转给 ${person.name}`)
      if (!people.length) throw new Error(`先在 ${config.baseUrl} 用飞书登录一次，再运行这个命令`)
      console.log(`有 ${count} 篇本机使用时写的文档。要转给谁？运行 ${HOME}/service adopt <序号>：\n${people.map((p, i) => `  ${i + 1}  ${p.name}`).join('\n')}`)
    } finally {
      store.close()
    }
  },
  async logs() {
    if (existsSync(LOG_FILE)) console.log(readFileSync(LOG_FILE, 'utf8').split('\n').slice(-51).join('\n'))
  },
  async uninstall() {
    await daemon?.uninstall()
    console.log(`已停止并移除后台服务。文档和配置仍保留在 ${HOME}`)
  },
}

const command = COMMANDS[process.argv[2] ?? '']
if (!command) {
  console.error('用法：service <status|update|connect|adopt|restart|logs|uninstall>')
  process.exitCode = 2
} else {
  await command().catch((err: Error) => {
    console.error(err.message)
    process.exitCode = 1
  })
}
