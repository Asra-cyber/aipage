#!/usr/bin/env node
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { VERSION } from '../version.ts'
import { findBrowser, withPage } from './browser.ts'
import { Client, CliError, EXIT } from './client.ts'
import { INSPECT, OVERFLOW, SETTLE, slices } from './layout.ts'

const HELP = `aipage ${VERSION}：写出和飞书文档一样的 HTML，并转成飞书文档；也可以自由排版

第一次使用先运行 aipage guide，里面有完整的写作说明。

写作
  guide [feishu|free]        写作说明。不写参数时，按用户在网页上选择的方式
  new <文件>                 生成一份可以直接改的文件，--template 指定模板
  check <文件>               检查格式，列出行号和修改建议
  shot <文件或 ID>           截图，并检查文字太小、重叠、超出边界等排版问题

保存与转换
  push <文件>                保存并得到网页地址，再次提交同一个文件会更新原来的文档
  publish <文件或 ID>        转成飞书文档
  switch <ID> <feishu|free>  在飞书文档和自由排版之间切换
  export <文件或 ID>         导出可以单独打开的 HTML 文件

按评论修改
  comments <文件或 ID>       取回用户在网页上提的意见，--wait 等用户提完
  reply <评论 ID> <说明>     改完后回复，说明改了什么

管理
  share <ID> <范围>          设置谁能打开，--edit 允许编辑
  list                       列出文档
  get <ID>                   取回 HTML 源码
  open [ID]                  在浏览器中打开
  delete <ID> --yes          删除文档，不影响已经转成的飞书文档
  login / logout / whoami    连接、断开、查看飞书账号

每个命令都支持 --help。文件写 - 表示从标准输入读取。

输出
  guide、get 直接输出内容。其他命令在终端里显示简要文字，被程序调用时输出 JSON；--json 强制输出 JSON。
  出错时 stderr 输出 {"error":{"code","message","hint"}}，hint 是建议的下一步。

退出码
  0 成功   1 其他错误   2 参数有误   3 需要登录或开通权限   4 内容不符合格式
  5 找不到   6 转成飞书文档失败   7 连接不上服务   8 等待超时（转换仍在后台继续）
`

const COMMAND_HELP: Record<string, string> = {
  guide: `aipage guide [feishu|free] [--palette 配色] [--style 风格]

输出写作说明。feishu 是飞书文档格式，free 是自由排版。
`,
  new: `aipage new <文件> [--template 名称] [--mode feishu|free] [--palette 配色] [--style 风格] [--force]

从模板生成文件，可用的模板、配色和风格见 aipage guide。--palette 用于飞书文档，--style 用于自由排版。默认用 showcase（飞书文档）或 article（自由排版）。
  --force    覆盖已有的文件
`,
  check: `aipage check <文件> [--sources]

返回 { ok, title, mode, problems: [{ level, message, hint, lines }], files }。
error 必须修改，否则内容会丢失或不能转成飞书文档；warning 已经自动处理。有 error 时退出码为 4。
  --sources    列出没有标来源的数字。文档里用过 source 时总会列出
`,
  shot: `aipage shot <文件或 ID> [-o 路径] [--width 像素] [--dark]

用这台电脑上的 Chrome 或 Edge 打开成品，截成图片，同时检查排版。给出文件时会先保存。
长页面会切成几张，files 是按顺序排列的图片路径，打开就能看到效果。
problems 列出排版问题和源码行号：流程图没画出来、图里的字太小、文字重叠或显示不全、内容超出屏幕（桌面和手机宽度都会查）、表格太窄、图片没显示、网页脚本出错。
  -o 路径          图片路径，多张时自动加上序号。默认放在临时目录
  --width 像素     窗口宽度，默认 1280；看手机上的效果用 390
  --dark           深色模式
`,
  push: `aipage push <文件> [--id ID] [--new]

保存文件，连同引用的本地图片和附件。返回 id、web_url 和 problems。
同一个文件再次提交会更新原来的文档。
  --id ID    更新指定的文档
  --new      不更新，另存一篇
`,
  publish: `aipage publish <文件或 ID> [--dry-run] [--use here|feishu] [--folder 链接] [--force] [--new] [--no-wait] [--timeout 秒]

转成飞书文档。给出文件时会先保存。已经转换过的会更新同一篇，只改有变化的段落，飞书里的其他修改和评论会保留。
  --dry-run        只列出会改哪些地方，不写入
  --use here       同一段两边都改过时，用这里的
  --use feishu     同一段两边都改过时，保留飞书的
  --folder 链接    新建的飞书文档放进这个飞书文件夹，默认放在“我的空间”
  --force          不管飞书里改了什么，整篇重写。飞书里的修改和评论会丢失
  --new            另建一篇飞书文档
  --no-wait        提交后立即返回
  --timeout 秒     最长等待时间，默认 300

返回的 cloud.url 是飞书文档链接，cloud.notes 是没能写进去的内容，plan 是这次改了哪些地方：edited、added、removed 是处数，comments 是会丢失的评论数，kept 是保留下来的飞书里的修改。
两边都改过同一段时返回 CLOUD_CHANGED，conflicts 列出每一处的 here 和 there，先问用户用哪一边。
`,
  comments: `aipage comments <文件或 ID> [--wait] [--timeout 秒]

取回用户在网页上圈出来、并且点了“交给 AI”的意见。每条有 id、quote（圈中的原文）、where、lines（行号）、source（那一段源码）和 notes（往来的话，按时间排列，同事写的带有 name）。
只有文档的作者可以取。同事的评论，作者看过并交给 AI 之后才会出现在这里。
  --wait           没有意见时一直等，直到用户点“交给 AI”
  --timeout 秒     最长等多久，默认 1800

finished 为 true 表示用户没有别的意见了。stale 为 true 表示网页上的内容和本地文件不同，先用 aipage get <ID> -o <文件> --force 取回再改。
改完先 push，再对每一条运行 aipage reply。
`,
  reply: `aipage reply <评论 ID> <说明>

回复一条意见，说明改了什么，或回答用户的问题。回复之后由用户在网页上确认和关闭。说明写 - 表示从标准输入读取。
返回的 remaining 是还没有回复的条数。
`,
  switch: `aipage switch <ID> <feishu|free> [--palette 配色] [--style 风格] [--use content|layout]

把已经保存的文档换成另一种写作方式。按固定规则转换，不经过大模型，文字不变。
切换之前的那一版会留着，没有改过就能原样切回去。返回的 lost 是没能带过去的内容。
  --use content    切换之后又改过时，按现在的内容重新排版
  --use layout     切换之后又改过时，用切换之前的那一版

换完用 aipage get <ID> -o <文件> 取回新的源码，再继续修改。
`,
  export: `aipage export <文件或 ID> [-o 路径] [--force]

导出一个独立的 HTML 文件，图片、样式和脚本都在里面。默认以标题命名，存到当前目录。
`,
  share: `aipage share <ID> <private|members> [--edit]

设置拿到链接的人能不能打开。
  private    只有自己
  members    能登录这个服务的人可以看，加上 --edit 可以编辑

公开到互联网（不用登录就能看）要由人在网页上确认：打开文档，在右上角的菜单里点「分享」。
`,
  list: `aipage list [--query 关键词] [--mode feishu|free]
`,
  get: `aipage get <ID> [-o 路径] [--force]

输出 HTML 源码。
`,
  open: `aipage open [ID] [--no-browser]

  --no-browser    只返回网址
`,
  delete: `aipage delete <ID> --yes

删除文档和它的图片、附件，无法恢复。已经转成的飞书文档不受影响。
`,
  login: `aipage login [--url 地址] [--no-wait] [--device-code 代码]

服务在这台电脑上时，在浏览器中登录飞书即可。服务在别处时，在浏览器里核对代码并允许。
  --url 地址           服务地址，登录后会记住
  --no-wait            立即返回网址，不等待确认
  --device-code 代码   确认之后，用它完成登录（仅服务在别处时）
`,
  logout: 'aipage logout\n\n断开飞书账号。\n',
  whoami: 'aipage whoami\n\n显示连接的飞书账号和写作设置。\n',
}

interface Problem {
  level: 'error' | 'warning'
  message: string
  hint?: string
  lines: number[]
}
interface Doc {
  id: string
  title: string
  mode: 'feishu' | 'free'
  web_url: string
  updated_at: string
  cloud: { state: 'none' | 'publishing' | 'ready' | 'failed'; url?: string; outdated?: boolean; stage?: string; progress?: number; error?: string; notes?: string[] }
}
interface Plan {
  edited: number
  added: number
  removed: number
  comments: number
  kept: { how: 'edited' | 'removed' | 'added'; text: string }[]
  conflicts: { line: number; here: string; there: string; choice?: string }[]
}
interface Task {
  id: string
  quote: string
  where: string
  lines: number[]
  source: string
  notes: { author: 'user' | 'ai'; name?: string; text: string; at: string }[]
}
interface Tasks {
  id: string
  title: string
  web_url: string
  stale?: boolean
  finished: boolean
  drafts: number
  comments: Task[]
}
interface Saved extends Doc {
  ok: boolean
  problems: Problem[]
  files: { ref: string; hash: string | null }[]
}
interface Me {
  feishu: { name: string } | null
  settings: { mode: string; style: string; palette: string }
}

const { values: flags, positionals } = parse()
const [command = '', ...args] = positionals
const asJson = Boolean(flags.json) || !process.stdout.isTTY
const client = new Client(flags.url)

function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' }, json: { type: 'boolean' }, url: { type: 'string' },
        template: { type: 'string' }, mode: { type: 'string' }, style: { type: 'string' }, palette: { type: 'string' }, id: { type: 'string' }, new: { type: 'boolean' },
        force: { type: 'boolean' }, folder: { type: 'string' }, wait: { type: 'boolean' }, 'no-wait': { type: 'boolean' }, timeout: { type: 'string' },
        output: { type: 'string', short: 'o' }, width: { type: 'string' }, dark: { type: 'boolean' }, query: { type: 'string' }, yes: { type: 'boolean' }, edit: { type: 'boolean' }, use: { type: 'string' }, 'dry-run': { type: 'boolean' }, sources: { type: 'boolean' }, 'no-browser': { type: 'boolean' }, 'device-code': { type: 'string' },
      },
    })
  } catch (err) {
    fail(new CliError('INVALID_ARGUMENT', (err as Error).message.split('. ')[0]!, 'aipage --help'))
  }
}

function fail(err: unknown): never {
  const e = err instanceof CliError ? err : new CliError('INTERNAL', (err as Error).message)
  if (process.stderr.isTTY) process.stderr.write(`${e.message}\n${conflictLines(e.detail.conflicts as Plan['conflicts'] | undefined)}${e.hint ? `建议：${e.hint}\n` : ''}`)
  else process.stderr.write(`${JSON.stringify({ error: { code: e.code, message: e.message, hint: e.hint, ...e.detail } })}\n`)
  process.exit(e.exitCode)
}

const conflictLines = (conflicts: Plan['conflicts'] = []) =>
  conflicts.map((c) => `${c.line ? `第 ${c.line} 行` : '这里删掉的一段'}\n  这里：${c.here || '（删掉了）'}\n  飞书：${c.there || '（删掉了）'}\n`).join('')

const planLines = ({ edited, added, removed, comments, kept }: Plan) => {
  const counts = [edited && `更新 ${edited} 处`, added && `新增 ${added} 处`, removed && `删除 ${removed} 处`].filter(Boolean)
  const how = { edited: '改过', removed: '删掉了', added: '新加了' }
  return [
    counts.length ? `${counts.join('、')}，其余内容不动` : '内容没有变化',
    ...(comments ? [`飞书里有 ${comments} 条评论会随着删掉的内容消失`] : []),
    ...(kept.length ? [`保留飞书里的 ${kept.length} 处修改：`, ...kept.map((k) => `  ${how[k.how]}：${k.text || '图片或表格'}`)] : []),
  ]
}

/** 结果只走 stdout，进度只走 stderr，方便程序解析 */
function print(data: unknown, human: string) {
  process.stdout.write(asJson ? `${JSON.stringify(data, null, 2)}\n` : `${human}\n`)
}

function oneArg(what: string): string {
  if (args.length !== 1) throw new CliError('INVALID_ARGUMENT', `需要指定${what}`, `aipage ${command} --help`)
  return args[0]!
}

function readInput(path: string): string {
  if (path !== '-' && !statSync(path, { throwIfNoEntry: false })?.isFile()) throw new CliError('INVALID_ARGUMENT', `找不到文件：${path}`)
  return readFileSync(path === '-' ? 0 : path, 'utf8')
}

function writeOutput(path: string, content: string | Uint8Array) {
  const file = resolve(path)
  if (existsSync(file) && !flags.force) throw new CliError('INVALID_ARGUMENT', `文件已存在：${file}`, '换一个路径，或加 --force 覆盖')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}

const isId = (value: string) => /^[a-z2-9]{12}$/.test(value) && !existsSync(value)
const docPath = (id: string, rest = '') => `/documents/${encodeURIComponent(id)}${rest}`
const openBrowser = (url: string) => execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], () => {})

const problemLines = (problems: Problem[]) =>
  problems.map((p) => `${p.level === 'error' ? '错误' : '提示'}  ${p.lines.length ? `第 ${p.lines.join('、')} 行：` : ''}${p.message}${p.hint ? `。${p.hint}` : ''}`)

/** 标识一个本地文件，再次提交时据此找到原来的文档 */
const keyOf = (path: string) => createHash('sha256').update(`${hostname()}\n${resolve(path)}`).digest('hex')

function timeoutOf(fallback: number): number {
  const value = Number(flags.timeout ?? fallback)
  if (!Number.isInteger(value) || value <= 0) throw new CliError('INVALID_ARGUMENT', '--timeout 需要正整数')
  return value * 1000
}

/** 源码里引用的数据文件，内容随源码一起送去检查 */
function dataFiles(html: string, base: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [, ref] of html.matchAll(/<(?:chart|table)\b[^>]*?\sdata\s*=\s*["']([^"']+)["']/gi)) {
    const file = localFile(ref!, base)
    if (file && statSync(file).size <= 2 * 1024 * 1024) out[ref!] = readFileSync(file, 'utf8')
  }
  return out
}
const localFile = (ref: string, base: string) => [ref, safeDecode(ref)].map((r) => resolve(base, r.replace(/[?#].*$/, ''))).find((p) => statSync(p, { throwIfNoEntry: false })?.isFile())

/** 保存文件，并上传新增或改过的图片和附件 */
async function push(path: string): Promise<Saved> {
  const html = readInput(path)
  const key = path === '-' || flags.new ? '' : keyOf(path)
  const base = path === '-' ? process.cwd() : dirname(resolve(path))
  const data = dataFiles(html, base)
  const saved = await (flags.id ? client.json<Saved>('PUT', docPath(flags.id), { html, data }) : client.json<Saved>('POST', '/documents', { html, key, data }))
  for (const file of saved.files) {
    // 只读取源码里确实写着的地址，服务端不能借此索要别的文件
    if (!html.includes(file.ref) && !html.includes(file.ref.replaceAll('&', '&amp;'))) continue
    const local = localFile(file.ref, base)
    if (!local) {
      if (!file.hash) saved.problems.push({ level: 'error', message: `找不到文件：${file.ref}`, hint: '检查路径，相对路径以 HTML 文件所在的目录为准', lines: linesOf(html, file.ref) })
      continue
    }
    const data = readFileSync(local)
    const hash = createHash('sha256').update(data).digest('hex').slice(0, 32)
    if (hash !== file.hash) await client.json('PUT', docPath(saved.id, `/files?ref=${encodeURIComponent(file.ref)}`), new Uint8Array(data))
    file.hash = hash
  }
  saved.ok = !saved.problems.some((p) => p.level === 'error')
  return saved
}

const linesOf = (text: string, needle: string) => text.split('\n').flatMap((line, i) => (line.includes(needle) ? [i + 1] : []))

function safeDecode(value: string) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** 参数可以是文档 ID，也可以是文件；文件会先保存 */
async function resolveDoc(ref: string): Promise<string> {
  if (isId(ref)) return ref
  const saved = await push(ref)
  if (!saved.ok) {
    process.stderr.write(asJson ? '' : `${problemLines(saved.problems).join('\n')}\n`)
    const first = saved.problems.find((p) => p.level === 'error')!
    throw new CliError('HAS_PROBLEMS', `第 ${first.lines[0] ?? '?'} 行，${first.message}`, `aipage check ${ref} 查看全部问题`)
  }
  return saved.id
}

const COMMANDS: Record<string, () => Promise<void>> = {
  async guide() {
    if (args.length > 1) throw new CliError('INVALID_ARGUMENT', '只能指定一种模式', 'aipage guide --help')
    const query = new URLSearchParams({ mode: args[0] ?? flags.mode ?? '', style: flags.style ?? '', palette: flags.palette ?? '' })
    process.stdout.write(await (await client.request('GET', `/guide?${query}`)).text())
  },

  async new() {
    const path = oneArg('文件')
    const mode = flags.mode ?? (flags.style ? 'free' : flags.palette ? 'feishu' : flags.template ? '' : (await client.json<Me>('GET', '/me')).settings.mode)
    const name = flags.template ?? (mode === 'free' ? 'article' : 'showcase')
    const query = new URLSearchParams({ mode, style: flags.style ?? '', palette: flags.palette ?? '' })
    const html = await (await client.request('GET', `/templates/${encodeURIComponent(name)}?${query}`)).text()
    if (path === '-') return void process.stdout.write(html)
    const file = writeOutput(path, html)
    print({ file, template: name }, `已生成 ${file}`)
  },

  async check() {
    const path = oneArg('文件')
    const html = readInput(path)
    const base = path === '-' ? process.cwd() : dirname(resolve(path))
    const result = await client.json<{ ok: boolean; title: string; mode: string; problems: Problem[]; files: string[] }>('POST', '/check', { html, data: dataFiles(html, base), sources: Boolean(flags.sources) })
    for (const ref of result.files) {
      if (localFile(ref, base)) continue
      result.problems.push({ level: 'error', message: `找不到文件：${ref}`, hint: '相对路径以 HTML 文件所在的目录为准', lines: linesOf(html, ref) })
      result.ok = false
    }
    print(result, problemLines(result.problems).join('\n') || `没有问题：《${result.title}》`)
    if (!result.ok) process.exitCode = EXIT.invalid
  },

  async shot() {
    const ref = oneArg('文件或文档 ID')
    const width = Number(flags.width ?? 1280)
    if (!Number.isInteger(width) || width < 280 || width > 3000) throw new CliError('INVALID_ARGUMENT', '--width 需要 280 到 3000 之间的整数')
    findBrowser()
    const id = await resolveDoc(ref)
    const { title } = await client.json<Doc>('GET', docPath(id))
    const dir = mkdtempSync(join(tmpdir(), 'aipage-shot-'))
    const source = join(dir, 'page.html')
    writeFileSync(source, new Uint8Array(await (await client.request('GET', docPath(id, '/export?lines=1'))).arrayBuffer()))
    const target = flags.output ? resolve(flags.output) : join(dir, 'page.png')
    const files: string[] = []
    try {
      const problems = await withPage(pathToFileURL(source).href, { width, height: width < 600 ? 844 : 900, dark: Boolean(flags.dark) }, async (page) => {
        await page.run(SETTLE)
        const { height, problems, solid } = await page.run<{ height: number; problems: Problem[]; solid: [number, number][] }>(INSPECT)
        const parts = slices(Math.min(height, 30_000), solid, 1500)
        for (const [i, part] of parts.entries()) {
          const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: part.top, width, height: part.height, scale: 1 } })
          const file = parts.length > 1 ? target.replace(/(\.png)?$/i, `-${i + 1}.png`) : target.replace(/(\.png)?$/i, '.png')
          mkdirSync(dirname(file), { recursive: true })
          writeFileSync(file, Buffer.from(data as string, 'base64'))
          files.push(file)
        }
        type Extra = { extra: number; line: number; tag: string } | null
        const wide = (found: Extra, where: string) => {
          if (found) problems.push({ level: 'warning', message: `${where}有内容超出屏幕 ${found.extra} 像素${found.tag ? `（<${found.tag}>）` : ''}`, hint: '用百分比或 max-width 限制宽度，长内容允许换行', lines: found.line ? [found.line] : [] })
        }
        wide(await page.run<Extra>(OVERFLOW), width < 600 ? '手机上' : '')
        if (width >= 600) {
          await page.size(390, 844)
          await sleep(200)
          wide(await page.run<Extra>(OVERFLOW), '手机上')
        }
        for (const message of new Set(page.errors)) problems.push({ level: 'warning', message: `网页脚本出错：${message}`, lines: [] })
        return problems
      })
      print({ id, title, files, width, problems }, [...files, ...(problems.length ? problemLines(problems) : ['没有发现排版问题'])].join('\n'))
    } finally {
      // 图片放在别处时，临时目录不再有用
      rmSync(files.some((f) => f.startsWith(dir)) ? source : dir, { recursive: true, force: true })
    }
  },

  async push() {
    const { files, ...saved } = await push(oneArg('文件'))
    print({ ...saved, files: files.map((f) => f.ref) }, [`${saved.id}  ${saved.title}`, saved.web_url, ...problemLines(saved.problems)].join('\n'))
    if (!saved.ok) process.exitCode = EXIT.invalid
  },

  async publish() {
    const ref = oneArg('文件或文档 ID')
    const timeout = timeoutOf(300)
    const id = await resolveDoc(ref)
    const options = { as_new: Boolean(flags.new), force: Boolean(flags.force), folder: flags.folder, use: flags.use }
    if (flags['dry-run']) {
      const { title, plan } = await client.json<Doc & { plan?: Plan }>('POST', docPath(id, '/publish'), { ...options, preview: true })
      const conflicts = plan?.conflicts.filter((c) => !c.choice) ?? []
      return print({ id, title, plan: plan ?? null }, plan ? [...planLines(plan), ...(conflicts.length ? [`有 ${conflicts.length} 处两边都改过：`, conflictLines(conflicts).trimEnd()] : [])].join('\n') : '会写一篇完整的飞书文档')
    }
    let doc = await client.json<Doc & { plan?: Plan }>('POST', docPath(id, '/publish'), options)
    const { plan } = doc
    const deadline = Date.now() + timeout
    while (doc.cloud.state === 'publishing' && !flags['no-wait']) {
      if (process.stderr.isTTY) process.stderr.write(`\r\x1b[K${doc.cloud.stage} ${doc.cloud.progress}%`)
      if (Date.now() > deadline) throw new CliError('TIMEOUT', '等待超时，转换仍在后台继续', `稍后再运行 aipage publish ${id}`)
      await sleep(600)
      doc = await client.json<Doc>('GET', docPath(id))
    }
    if (process.stderr.isTTY) process.stderr.write('\r\x1b[K')
    if (doc.cloud.state === 'failed') throw new CliError('PUBLISH_FAILED', `转换失败：${doc.cloud.error}`, `aipage publish ${id}`)
    const { title, web_url, cloud } = doc
    print({ id, title, web_url, cloud, ...(plan ? { plan } : {}) }, cloud.state === 'publishing' ? '已提交，正在后台转换' : [`《${title}》`, cloud.url, ...(plan ? planLines(plan) : []), ...(cloud.notes ?? [])].join('\n'))
  },

  async comments() {
    const ref = oneArg('文件或文档 ID')
    const timeout = timeoutOf(1800)
    const file = isId(ref) ? undefined : readInput(ref)
    const id = file === undefined ? ref : (await client.json<{ documents: Doc[] }>('GET', `/documents?key=${keyOf(ref)}`)).documents[0]?.id
    if (!id) throw new CliError('NOT_FOUND', `这个文件还没有提交过：${ref}`, `先运行 aipage push ${ref}，或写文档 ID`)
    const query = new URLSearchParams({ agent: '1', ...(flags.wait ? { wait: '1' } : {}), ...(file === undefined ? {} : { hash: createHash('sha256').update(file).digest('hex') }) })
    const fetchTasks = () => client.json<Tasks>('GET', docPath(id, `/comments?${query}`))
    let result = await fetchTasks()
    if (flags.wait && !result.comments.length) {
      if (process.stderr.isTTY) process.stderr.write(`等用户在 ${result.web_url} 提意见\n`)
      for (const deadline = Date.now() + timeout; !result.comments.length && !result.finished; ) {
        if (Date.now() > deadline) throw new CliError('TIMEOUT', '用户还没有提交意见', `aipage comments ${ref} --wait`)
        await sleep(2000)
        try {
          result = await fetchTasks()
        } catch (err) {
          // 等待期间服务重启或网络断开，恢复后继续
          if (!(err instanceof CliError && err.code === 'SERVICE_UNAVAILABLE')) throw err
        }
      }
    }
    const next = result.stale && result.comments.length ? `网页上的内容和本地文件不同，先运行 aipage get ${id} -o ${ref} --force 取回，再修改`
      : result.comments.length ? '改完先提交，再对每一条运行 aipage reply <评论 ID> "说明"'
      : result.finished ? '用户没有别的意见了'
      : result.drafts ? `用户还有 ${result.drafts} 条没有交给 AI，请用户在网页上点“交给 AI”` : '没有待处理的意见'
    const lines = result.comments.flatMap((t) => [
      `${t.id}  ${t.where}${t.lines.length ? `，第 ${t.lines.join('–')} 行` : ''}${t.quote ? `：「${t.quote.replace(/\s+/g, ' ').slice(0, 60)}」` : ''}`,
      ...t.notes.map((n) => `          ${n.author === 'ai' ? 'AI：' : n.name ? `${n.name}：` : ''}${n.text.replaceAll('\n', '\n          ')}`),
    ])
    print({ ...result, next }, [...lines, next].join('\n'))
  },

  async reply() {
    const [id, words] = args
    if (!id || !words || args.length > 2) throw new CliError('INVALID_ARGUMENT', '需要指定评论 ID 和说明，说明用引号括起来', 'aipage reply --help')
    const text = words === '-' ? readFileSync(0, 'utf8') : words
    const result = await client.json<{ id: string; remaining: number }>('POST', `/comments/${encodeURIComponent(id)}/replies`, { text })
    print(result, `已回复${result.remaining ? `，还有 ${result.remaining} 条没有回复` : '，全部回复完了'}`)
  },

  async switch() {
    const [id, mode] = args
    if (!id || !mode || args.length > 2) throw new CliError('INVALID_ARGUMENT', '需要指定文档 ID，以及 feishu 或 free', 'aipage switch --help')
    const doc = await client.json<Doc & { lost: string[] }>('POST', docPath(id, '/mode'), { mode, style: flags.style, palette: flags.palette, use: flags.use })
    print(doc, [`《${doc.title}》已换成${doc.mode === 'feishu' ? '飞书文档' : '自由排版'}`, doc.web_url, ...(doc.lost.length ? [`没能带过去：${doc.lost.join('、')}`] : [])].join('\n'))
  },

  async export() {
    const id = await resolveDoc(oneArg('文件或文档 ID'))
    const { title } = await client.json<Doc>('GET', docPath(id))
    const path = flags.output ?? `${title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80)}.html`
    const body = new Uint8Array(await (await client.request('GET', docPath(id, '/export'))).arrayBuffer())
    if (path === '-') return void process.stdout.write(body)
    const file = writeOutput(extname(path) ? path : `${path}.html`, body)
    print({ file, size: body.byteLength }, `已导出 ${file}`)
  },

  async share() {
    const [id, share] = args
    if (!id || !share || args.length > 2) throw new CliError('INVALID_ARGUMENT', '需要指定文档 ID，以及 private 或 members', 'aipage share --help')
    const doc = await client.json<Doc & { share: string; can_edit: boolean }>('PUT', docPath(id, '/share'), { share, can_edit: Boolean(flags.edit) })
    print(doc, `《${doc.title}》${doc.share === 'private' ? '只有你能打开' : `已分享，能登录这个服务的人可以${doc.can_edit ? '编辑' : '查看'}`}\n${doc.web_url}`)
  },

  async list() {
    const query = new URLSearchParams({ query: flags.query ?? args.join(' '), mode: flags.mode ?? '' })
    const result = await client.json<{ documents: Doc[] }>('GET', `/documents?${query}`)
    print(result, result.documents.map((d) => `${d.id}  ${d.title}${d.cloud.url ? `\n              ${d.cloud.url}${d.cloud.outdated ? '（有未同步的修改）' : ''}` : ''}`).join('\n') || '没有文档')
  },

  async get() {
    const html = await (await client.request('GET', docPath(oneArg('文档 ID'), '/source'))).text()
    if (!flags.output) return void process.stdout.write(html)
    const file = writeOutput(flags.output, html)
    print({ file }, `已保存 ${file}`)
  },

  async open() {
    const url = args.length ? (await client.json<Doc>('GET', docPath(oneArg('文档 ID')))).web_url : `${client.url}/`
    if (!flags['no-browser']) openBrowser(url)
    print({ url }, flags['no-browser'] ? url : `已在浏览器中打开 ${url}`)
  },

  async delete() {
    const path = docPath(oneArg('文档 ID'))
    if (!flags.yes) {
      const doc = await client.json<Doc>('GET', path)
      throw new CliError('INVALID_ARGUMENT', `将删除《${doc.title}》，需要确认`, `aipage delete ${doc.id} --yes`)
    }
    const doc = await client.json<{ title: string }>('DELETE', path)
    print(doc, `已删除《${doc.title}》`)
  },

  async login() {
    const health = await client.health()
    if (health.local) return loginLocal()
    if (!health.configured) throw new CliError('NOT_CONFIGURED', '服务还没有连接飞书应用', `在浏览器打开 ${client.url}/login 完成配置`)
    // 登录完成前地址还没有记住，下一步命令必须带上，否则会连到默认的本机服务
    const confirm = (code: string) => `aipage login --url ${client.url} --device-code ${code}`
    let deviceCode = flags['device-code']
    if (!deviceCode) {
      const device = await client.json<{ device_code: string; user_code: string; verification_url: string }>('POST', '/auth/device')
      const prompt = `请在浏览器中核对代码 ${device.user_code} 并点「允许」：\n${device.verification_url}`
      if (flags['no-wait']) return print({ ...device, next: `确认后运行 ${confirm(device.device_code)}` }, prompt)
      process.stderr.write(`${prompt}\n`)
      if (process.stderr.isTTY) openBrowser(device.verification_url)
      deviceCode = device.device_code
    }
    for (;;) {
      const { token } = await client.json<{ token?: string }>('POST', '/auth/device/token', { device_code: deviceCode })
      if (token) {
        client.saveToken(token)
        break
      }
      if (flags['no-wait']) throw new CliError('AUTH_REQUIRED', '还没有在浏览器中确认登录', confirm(deviceCode))
      await sleep(2000)
    }
    await COMMANDS.whoami!()
  },

  async logout() {
    await client.raw('POST', '/logout')
    client.saveToken(undefined)
    print({ ok: true }, '已断开')
  },

  async whoami() {
    const me = await client.json<Me>('GET', '/me')
    print({ ...me, url: client.url }, `${me.feishu ? me.feishu.name : '没有连接飞书账号'}（${client.url}）`)
  },
}

/** 服务在本机时，命令行和网页共用同一个飞书账号，网页登录后命令行直接可用 */
async function loginLocal() {
  const url = `${client.url}/login`
  const connected = async () => (await client.json<Me>('GET', '/me')).feishu
  if (!(await connected())) {
    if (flags['no-wait']) return print({ verification_url: url }, `在浏览器中登录飞书：${url}`)
    process.stderr.write(`在浏览器中登录飞书：${url}\n`)
    if (process.stderr.isTTY) openBrowser(url)
    for (const deadline = Date.now() + 600_000; !(await connected()); ) {
      if (Date.now() > deadline) throw new CliError('TIMEOUT', '等待登录超时', 'aipage login')
      await sleep(2000)
    }
  }
  if (flags.url) client.saveToken(undefined)
  await COMMANDS.whoami!()
}

if (flags.version) {
  process.stdout.write(`${VERSION}\n`)
} else if (flags.help || !command || command === 'help') {
  const topic = command === 'help' ? (args[0] ?? '') : command
  process.stdout.write(COMMAND_HELP[topic] ?? HELP)
} else if (!Object.hasOwn(COMMANDS, command)) {
  fail(new CliError('INVALID_ARGUMENT', `没有「${command}」这个命令`, 'aipage --help'))
} else {
  await COMMANDS[command]!().catch(fail)
}

