/** 让服务在后台常驻、开机自动启动、异常退出后重启。macOS 用 launchd，Linux 用 systemd */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { esc } from './lib/html.ts'

const run = promisify(execFile)
const uid = process.getuid?.() ?? 0

export interface Daemon {
  installed(): boolean
  /** 写入或更新系统的服务配置 */
  install(): Promise<void>
  start(): Promise<void>
  stop(): Promise<void>
  uninstall(): Promise<void>
}

export interface Program {
  /** 装在别的目录时名字不同，互不影响。默认目录为空 */
  suffix: string
  args: string[]
  logFile: string
}

/** 当前系统没有可用的常驻方式时返回 null */
export async function daemonFor(program: Program): Promise<Daemon | null> {
  if (process.platform === 'darwin') return launchd(program)
  if (process.platform === 'linux') return systemd(program)
  return null
}

// ───────────────────────── macOS ─────────────────────────

function launchd({ suffix, args, logFile }: Program): Daemon {
  const label = `com.aipage.server${suffix && `.${suffix}`}`
  const file = join(homedir(), 'Library/LaunchAgents', `${label}.plist`)
  const domain = `gui/${uid}`
  const loaded = () => run('launchctl', ['print', `${domain}/${label}`]).then(() => true, () => false)
  const stop = async () => {
    if (!(await loaded())) return
    await run('launchctl', ['bootout', `${domain}/${label}`]).catch(() => {})
    for (let i = 0; i < 50 && (await loaded()); i++) await sleep(100)
  }
  return {
    installed: () => existsSync(file),
    async install() {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((s) => `    <string>${esc(s)}</string>`).join('\n')}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>${esc(logFile)}</string>
  <key>StandardErrorPath</key><string>${esc(logFile)}</string>
</dict>
</plist>
`)
    },
    start: async () => void (await run('launchctl', ['bootstrap', domain, file])),
    stop,
    async uninstall() {
      await stop()
      rmSync(file, { force: true })
    },
  }
}

// ───────────────────────── Linux ─────────────────────────

/** systemd 里 % 和 $ 有特殊含义 */
const plain = (value: string) => value.replace(/%/g, '%%')
const quoted = (value: string) => `"${plain(value).replace(/[\\"]/g, '\\$&').replace(/\$/g, '$$$$')}"`

/** 普通用户装在自己名下，不需要 sudo；root 装成系统服务 */
async function systemd({ suffix, args, logFile }: Program): Promise<Daemon | null> {
  const isRoot = uid === 0
  const env = { ...process.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? `/run/user/${uid}` }
  const systemctl = (...rest: string[]) => run('systemctl', [...(isRoot ? [] : ['--user']), ...rest], { env })
  const available = () => systemctl('show', '--property=Version').then(() => true, () => false)

  // 没有这一步，用户退出登录后服务会停，开机也不会自动启动
  let lingers = isRoot
  if (!isRoot) {
    const { username } = userInfo()
    // 要写明用户名：不在登录会话里运行时（例如自动化脚本），系统认不出是谁
    await run('loginctl', ['enable-linger', username]).catch(() => {})
    lingers = await run('loginctl', ['show-user', username, '--property=Linger']).then(({ stdout }) => stdout.includes('yes'), () => false)
    for (let i = 0; lingers && i < 25 && !(await available()); i++) await sleep(200)
  }
  if (!(await available())) return null

  const name = `aipage${suffix && `-${suffix}`}.service`
  const file = join(isRoot ? '/etc/systemd/system' : join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'systemd/user'), name)
  return {
    installed: () => existsSync(file),
    async install() {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `[Unit]
Description=aipage
After=network-online.target

[Service]
ExecStart=${args.map(quoted).join(' ')}
Restart=on-failure
RestartSec=2
UMask=0077
StandardOutput=append:${plain(logFile)}
StandardError=append:${plain(logFile)}

[Install]
WantedBy=${isRoot ? 'multi-user.target' : 'default.target'}
`)
      await systemctl('daemon-reload')
      await systemctl('enable', name)
      if (!lingers) console.log(`提示：退出登录后服务会停止。要一直运行，执行一次 sudo loginctl enable-linger ${userInfo().username}`)
    },
    async start() {
      // systemd 限制 10 秒内最多启动 5 次，用来拦住反复崩溃的程序。用户自己连着更新、重启不该被拦，先清掉计数
      await systemctl('reset-failed', name).catch(() => {})
      await systemctl('start', name)
    },
    stop: async () => void (await systemctl('stop', name).catch(() => {})),
    async uninstall() {
      await systemctl('disable', '--now', name).catch(() => {})
      rmSync(file, { force: true })
      await systemctl('daemon-reload').catch(() => {})
    },
  }
}
