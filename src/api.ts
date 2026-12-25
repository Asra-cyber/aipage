import { createHash } from 'node:crypto'
import { type Context, Hono } from 'hono'
import type { Auth, Viewer } from './auth.ts'
import { type Config, isConfigured } from './config.ts'
import type { Doc, Settings, Store } from './db.ts'
import { ApiError } from './errors.ts'
import { exportHtml, exportMarkdown, fileTitle, tocNav } from './export.ts'
import type { Side } from './feishu/sync.ts'
import type { EditNode } from './format/editable.ts'
import { LANGUAGES } from './format/languages.ts'
import { languageId } from './format/names.ts'
import { PALETTES } from './format/palettes.ts'
import { highlight } from './format/render.ts'
import type { Mode } from './format/source.ts'
import type { Problem } from './format/types.ts'
import type { FreeChanges } from './free/edit.ts'
import { STYLES, styleCss, TEMPLATES, templateSource } from './free/presets.ts'
import { guide } from './guide.ts'
import type { Edit, Inspection, Library } from './library.ts'
import { allows, type Role, SHARES } from './sharing.ts'
import { formatWhen } from './views/home.ts'
import { avatar, avatars, byline } from './views/people.ts'

export type Env = { Variables: { viewer: Viewer; via: 'web' | 'cli' } }

const iso = (ms: number) => (ms ? new Date(ms).toISOString() : null)

/** 转成飞书文档是所有者自己的事，链接和状态不给别人看 */
export const summary = (d: Doc, baseUrl: string, role: Role = 'owner') => ({
  id: d.id,
  title: d.title,
  mode: d.mode,
  ...(d.mode === 'free' ? { style: d.style } : { palette: d.style }),
  web_url: `${baseUrl}/d/${d.id}/`,
  word_count: d.word_count,
  excerpt: d.excerpt,
  created_at: iso(d.created_at),
  updated_at: iso(d.updated_at),
  role,
  share: d.share,
  can_edit: d.can_edit,
  cloud: role !== 'owner' ? { state: 'none' } : {
    state: d.cloud_state || 'none',
    ...(d.cloud_url ? { url: d.cloud_url, outdated: d.cloud_source_at !== d.updated_at } : {}),
    ...(d.cloud_state === 'publishing' ? { stage: d.cloud_stage, progress: d.cloud_progress } : {}),
    ...(d.cloud_state === 'failed' ? { error: d.cloud_error } : {}),
    ...(d.cloud_notes.length ? { notes: d.cloud_notes } : {}),
  },
})

const verdict = (problems: Problem[]) => ({ ok: !problems.some((p) => p.level === 'error'), problems })

const modeOf = (value: unknown): Mode => {
  if (value === 'feishu' || value === 'free') return value
  throw new ApiError(400, 'INVALID_ARGUMENT', `没有模式「${value}」`, '可选 feishu（飞书文档）、free（自由排版）')
}
const styleOf = (value: unknown): string => {
  if (!value) return ''
  if (typeof value === 'string' && STYLES.some((s) => s.name === value)) return value
  throw new ApiError(400, 'INVALID_ARGUMENT', `没有风格「${value}」`, `可选 ${STYLES.map((s) => s.name).join('、')}`)
}

const paletteFrom = (value: unknown): string => {
  if (!value) return ''
  if (PALETTES.some((p) => p.name === value)) return String(value)
  throw new ApiError(400, 'INVALID_ARGUMENT', `没有配色「${value}」`, `可选 ${PALETTES.map((p) => p.name).join('、')}`)
}

/** 不需要登录的接口：健康检查与命令行登录 */
export function publicApi(config: Config, auth: Auth, version: string) {
  const api = new Hono()
  api.get('/health', (c) => c.json({ ok: true, service: 'aipage', version, local: auth.local, configured: isConfigured(config) }))
  api.post('/auth/device', (c) => {
    if (!isConfigured(config)) throw new ApiError(409, 'NOT_CONFIGURED', '服务还没有连接飞书应用', '请管理员在服务器上运行 ~/.aipage/service connect')
    return c.json(auth.beginDevice())
  })
  api.post('/auth/device/token', async (c) => {
    const { device_code } = await c.req.json<{ device_code?: string }>()
    const token = auth.claimDevice(String(device_code ?? ''))
    return token ? c.json({ token }) : c.json({ pending: true }, 202)
  })
  return api
}

export function privateApi(config: Config, store: Store, library: Library) {
  const api = new Hono<Env>()
  /** 按 id 打开文档。默认只有所有者可以，对别人开放的接口要写明 need */
  const open = async (c: Context<Env>, need: Role = 'owner') => {
    const id = c.req.param('id')!
    const found = await library.access(c.get('viewer'), id)
    if (!found) throw new ApiError(404, 'NOT_FOUND', `没有找到文档「${id}」`, '用 aipage list 查看已有文档。别人的文档要先分享给你')
    if (!allows(found.role, need)) throw new ApiError(403, 'FORBIDDEN', need === 'owner' ? '只有文档的作者可以这样做' : '你只能查看这篇文档', need === 'owner' ? undefined : '请作者在「分享」里开启编辑')
    return found
  }
  const find = async (c: Context<Env>, need?: Role): Promise<Doc> => (await open(c, need)).doc
  const htmlFrom = async (body: Promise<unknown>) => {
    const { html, ...rest } = ((await body) ?? {}) as Record<string, unknown>
    if (typeof html !== 'string' || !html.trim()) throw new ApiError(400, 'INVALID_ARGUMENT', '缺少 HTML 内容')
    return { html, rest }
  }
  /** 引用的数据文件的内容，随源码一起送来检查 */
  const dataFrom = (value: unknown): Record<string, string> =>
    value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string')) : {}
  /** files 里带上已有文件的摘要，命令行据此只上传新增和改过的 */
  const saved = (doc: Doc, inspection: Inspection, role?: Role) => {
    const have = new Map(store.assets(doc.id).map((a) => [a.ref, a.file.split('.')[0]]))
    // 按评论修改是作者的事，不提示其他人
    const comments = (role ?? 'owner') === 'owner' ? library.review.counts(doc.id) : undefined
    return { ...summary(doc, config.baseUrl, role), ...(comments ? { comments } : {}), ...verdict(inspection.problems), files: inspection.files.map((ref) => ({ ref, hash: have.get(ref) ?? null })) }
  }

  api.get('/me', (c) => {
    const { user } = c.get('viewer')
    return c.json({ feishu: user ? { name: user.name } : null, settings: store.settings(c.get('viewer').owner) })
  })

  // ── 写作说明、风格和模板 ──

  api.put('/settings', async (c) => {
    const body = await c.req.json<Partial<Settings>>()
    const { owner } = c.get('viewer')
    const now = store.settings(owner)
    const next = {
      mode: body.mode === undefined ? now.mode : modeOf(body.mode),
      style: body.style === undefined ? now.style : styleOf(body.style),
      palette: body.palette === undefined ? now.palette : paletteFrom(body.palette),
    }
    store.saveSettings(owner, next)
    return c.json(next)
  })

  api.get('/guide', (c) => {
    const { mode, style, palette, chat } = c.req.query()
    const settings = store.settings(c.get('viewer').owner)
    const text = guide({ mode: mode ? modeOf(mode) : settings.mode, style: style ? styleOf(style) : settings.style, palette: palette ? paletteFrom(palette) : settings.palette, chosen: !mode, chat: chat === '1' })
    return c.body(text, 200, { 'content-type': 'text/markdown; charset=utf-8' })
  })

  api.get('/presets', (c) => c.json({ styles: STYLES, palettes: PALETTES.map(({ colors: _, ...p }) => p), templates: TEMPLATES }))
  api.get('/styles/:name', (c) => c.body(styleCss(styleOf(c.req.param('name'))), 200, { 'content-type': 'text/css; charset=utf-8' }))
  api.get('/templates/:name', (c) => {
    const settings = store.settings(c.get('viewer').owner)
    const mode = c.req.query('mode') ? modeOf(c.req.query('mode')) : undefined
    const template = TEMPLATES.find((t) => t.name === c.req.param('name') && (!mode || t.mode === mode))
    if (!template) {
      const names = TEMPLATES.filter((t) => !mode || t.mode === mode).map((t) => t.name)
      throw new ApiError(404, 'NOT_FOUND', `没有模板「${c.req.param('name')}」`, `可用：${names.join('、')}`)
    }
    const look = template.mode === 'free' ? styleOf(c.req.query('style')) || settings.style || template.style : paletteFrom(c.req.query('palette')) || settings.palette
    return c.body(templateSource(template, look), 200, { 'content-type': 'text/html; charset=utf-8' })
  })

  api.post('/check', async (c) => {
    const { html, rest } = await htmlFrom(c.req.json())
    const { title, mode, style, problems, files } = library.inspect(html, { data: dataFrom(rest.data), sources: rest.sources === true })
    return c.json({ title, mode, ...(mode === 'free' ? { style } : { palette: style }), ...verdict(problems), files })
  })

  // ── 文档 ──

  api.get('/documents', (c) => {
    const { query = '', mode = '', key } = c.req.query()
    if (key) {
      const doc = store.docByKey(c.get('viewer').owner, key)
      return c.json({ documents: doc ? [summary(doc, config.baseUrl)] : [] })
    }
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const docs = store.docs(c.get('viewer').owner).filter((d) => {
      const text = `${d.title} ${d.excerpt}`.toLowerCase()
      return (!mode || d.mode === modeOf(mode)) && words.every((w) => text.includes(w))
    })
    return c.json({ documents: docs.map((d) => summary(d, config.baseUrl)) })
  })

  /** key 标识来源文件，相同时更新原来的文档 */
  api.post('/documents', async (c) => {
    const { html, rest } = await htmlFrom(c.req.json())
    const { doc, inspection } = await library.save(c.get('viewer'), html, { key: typeof rest.key === 'string' ? rest.key : '', data: dataFrom(rest.data), via: c.get('via') })
    return c.json(saved(doc, inspection))
  })

  api.get('/documents/:id', async (c) => {
    const { doc, role } = await open(c, 'editor')
    const { toc, ...inspection } = library.inspect(doc.html, { docId: doc.id })
    return c.json({ ...saved(doc, { ...inspection, toc }, role), toc })
  })

  api.put('/documents/:id', async (c) => {
    const { html, rest } = await htmlFrom(c.req.json())
    const { doc: before, role } = await open(c, 'editor')
    const { doc, inspection } = await library.save(c.get('viewer'), html, { doc: before, data: dataFrom(rest.data), via: c.get('via') })
    return c.json(saved(doc, inspection, role))
  })

  /** 分享范围和是否可以编辑。公开到互联网要由人在网页上确认，命令行多半是 AI 在用，不能设 */
  api.put('/documents/:id/share', async (c) => {
    const { share, can_edit } = await c.req.json<{ share?: string; can_edit?: boolean }>()
    const next = SHARES.find((s) => s === share)
    if (!next) throw new ApiError(400, 'INVALID_ARGUMENT', `没有分享范围「${share}」`, `可选 ${SHARES.join('、')}`)
    const doc = await find(c)
    if (next === 'public' && doc.share !== 'public' && c.get('via') === 'cli') {
      throw new ApiError(403, 'NEEDS_PERSON', '公开到互联网要由人在网页上确认', `打开 ${config.baseUrl}/d/${doc.id}/ ，在右上角的菜单里点「分享」`)
    }
    return c.json(summary(library.setShare(doc, next, can_edit === true), config.baseUrl))
  })

  api.post('/documents/:id/restore', async (c) => {
    const { revision } = await c.req.json<{ revision?: number }>()
    return c.json(summary(await library.restore(c.get('viewer'), await find(c), Number(revision)), config.baseUrl))
  })

  api.put('/documents/:id/palette', async (c) => {
    const { palette } = await c.req.json<{ palette?: string }>()
    const { doc, role } = await open(c, 'editor')
    return c.json(summary(await library.setPalette(c.get('viewer'), doc, paletteFrom(palette)), config.baseUrl, role))
  })

  api.put('/documents/:id/style', async (c) => {
    const { style } = await c.req.json<{ style?: string }>()
    const { doc, role } = await open(c, 'editor')
    return c.json(summary(await library.setStyle(c.get('viewer'), doc, styleOf(style)), config.baseUrl, role))
  })

  /** 在飞书文档和自由排版之间切换。lost 是没能带过去的内容 */
  api.post('/documents/:id/mode', async (c) => {
    const { mode, style, palette, use } = await c.req.json<Record<string, unknown>>()
    if (use !== undefined && use !== 'content' && use !== 'layout') throw new ApiError(400, 'INVALID_ARGUMENT', `use 不能是「${use}」`, '可选 content（按现在的内容重新排版）、layout（用原来的版面）')
    const { doc, lost } = await library.switchMode(c.get('viewer'), await find(c), modeOf(mode), { style: styleOf(style), palette: paletteFrom(palette), use })
    return c.json({ ...summary(doc, config.baseUrl), lost })
  })

  // ── 在网页上编辑 ──

  /** 编辑器需要跟着变的部分：作者和协作者、目录、问题 */
  const around = (doc: Doc, role: Role, inspection: Inspection) => ({
    ...summary(doc, config.baseUrl, role), byline: byline(doc, library.people(doc), config.timeZone).value, avatars: avatars(library.people(doc)).value, problems: library.locate(doc, inspection), toc: inspection.toc, toc_html: tocNav(inspection.toc)?.value ?? '',
  })

  api.get('/documents/:id/content', async (c) => {
    const { doc, role } = await open(c, 'editor')
    const viewer = c.get('viewer')
    const recent = library.recentEditor(doc, viewer) ?? null
    if (doc.mode === 'free') return c.json({ ...summary(doc, config.baseUrl, role), recent, html: doc.html })
    const { inspection, ...rest } = library.editable(doc)
    return c.json({ ...around(doc, role, inspection), recent, ...rest })
  })

  /** 自动保存。base 是上一次拿到的 updated_at，用来发现别处的修改 */
  api.put('/documents/:id/content', async (c) => {
    const body = await c.req.json<Record<string, unknown>>()
    const { title, content, html, changes } = body
    const base = Date.parse(String(body.base))
    if (Number.isNaN(base)) throw new ApiError(400, 'INVALID_ARGUMENT', '缺少 base', '传上一次拿到的 updated_at')
    let edit: Edit
    if (Array.isArray(content) && typeof title === 'string') edit = { title, content: content as EditNode[] }
    else if (typeof html === 'string' && changes && typeof changes === 'object') edit = { html, changes: changes as FreeChanges, title: typeof title === 'string' ? title : undefined }
    else throw new ApiError(400, 'INVALID_ARGUMENT', '需要 title 和 content，或者 html 和 changes')
    const { doc: before, role } = await open(c, 'editor')
    const { doc, inspection } = await library.saveEdit(c.get('viewer'), before, edit, { base, force: body.force === true, done: body.done === true })
    return c.json(around(doc, role, inspection))
  })

  /** 把一小段 HTML 换成编辑器里的内容 */
  api.post('/documents/:id/fragment', async (c) => {
    const { html } = await htmlFrom(c.req.json())
    return c.json({ content: library.fragment(await find(c, 'editor'), html) })
  })

  api.post('/highlight', async (c) => {
    const { text, language } = await c.req.json<{ text?: string; language?: string }>()
    return c.json({ html: highlight(String(text ?? ''), LANGUAGES[languageId(String(language ?? '')) ?? 1]?.[1]) })
  })

  api.delete('/documents/:id', async (c) => {
    const doc = await find(c)
    await library.remove(doc)
    return c.json({ id: doc.id, title: doc.title, deleted: true })
  })

  api.get('/documents/:id/source', async (c) => c.body((await find(c, 'editor')).html, 200, { 'content-type': 'text/plain; charset=utf-8' }))

  api.get('/documents/:id/export', async (c) => {
    const doc = await find(c, 'reader')
    const format = c.req.query('format') || 'html'
    if (format !== 'html' && format !== 'md') throw new ApiError(400, 'INVALID_ARGUMENT', `不能导出成「${format}」`, '可选 html、md')
    const { name, type, body } = format === 'md' ? await exportMarkdown(library, doc, config.timeZone) : { name: `${fileTitle(doc)}.html`, type: 'text/html; charset=utf-8', body: await exportHtml(library, doc, c.req.query('lines') === '1') }
    return c.body(body as string | Uint8Array<ArrayBuffer>, 200, {
      'content-type': type,
      'content-disposition': `attachment; filename="document.${name.split('.').pop()}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    })
  })

  api.put('/documents/:id/files', async (c) => {
    const doc = await find(c, 'editor')
    const { ref, file, size } = await library.saveAsset(doc, c.req.query('ref') ?? '', new Uint8Array(await c.req.arrayBuffer()), c.get('via') === 'cli' ? c.get('viewer') : undefined)
    return c.json({ ref, file, size })
  })

  // ── 评论 ──
  // 能打开文档并且登录了的人都能评论。交给 AI、取回飞书里的评论，以及 AI 取走和回复，都只有作者可以

  const nameOf = (user: string) => (library.local ? undefined : library.person(user)?.name)
  /** 网页上每句话前面的头像和姓名，时间和标题下面的用同一个时区 */
  const signOf = (user: string) => {
    const person = library.person(user)
    return person && { name: person.name, face: avatar(person).value }
  }
  const known = <T extends { guest?: boolean }>(found: T): T => {
    if (found.guest) throw new ApiError(401, 'AUTH_REQUIRED', '登录后才能评论')
    return found
  }
  /** 按评论 ID 打开：先看能不能打开它所在的文档。看不到的评论和不存在的结果一样 */
  const openComment = async (c: Context<Env>) => {
    const id = c.req.param('id')!
    const user = c.get('viewer').owner
    const at = store.comment(id)
    const found = at && (await library.access(c.get('viewer'), at.doc_id))
    // 核对身份可能要一会儿，其间评论可能变了
    const comment = found && store.comment(id)
    if (!comment || !library.review.visible(found.doc, comment, user)) throw new ApiError(404, 'NOT_FOUND', `没有找到评论「${id}」`, '用 aipage comments <文件或 ID> 查看待处理的评论')
    return { ...known(found), comment, can: library.review.rights(found.doc, comment, user) }
  }
  const must = (allowed: boolean, message: string) => {
    if (!allowed) throw new ApiError(403, 'FORBIDDEN', message)
  }
  const byUser = (c: Context<Env>) => {
    if (c.get('via') !== 'web') throw new ApiError(403, 'USER_ONLY', '提意见、关闭和删除评论，由用户在网页上完成', '改完后用 aipage reply 回复')
  }

  /** 网页取全部评论；agent=1 是命令行取待处理的，hash 是本地文件的摘要 */
  api.get('/documents/:id/comments', async (c) => {
    const { agent, wait, hash } = c.req.query()
    const { doc } = known(await open(c, agent === '1' ? 'owner' : 'reader'))
    const user = c.get('viewer').owner
    if (agent !== '1') return c.json({ version: doc.updated_at, by_me: (doc.updated_by || doc.owner) === user, agent: library.review.agent(doc), comments: library.review.view(doc, user, signOf).map((x) => ({ ...x, notes: x.notes.map((n) => ({ ...n, when: formatWhen(n.at, config.timeZone) })) })) })
    const { finished, tasks } = library.review.tasks(doc, wait === '1', nameOf)
    const stale = hash && hash !== createHash('sha256').update(doc.html).digest('hex')
    return c.json({ id: doc.id, title: doc.title, web_url: `${config.baseUrl}/d/${doc.id}/`, ...(stale ? { stale: true } : {}), finished, drafts: library.review.counts(doc.id)?.draft ?? 0, comments: tasks.map((t) => ({ ...t, notes: t.notes.map((n) => ({ ...n, at: iso(n.at) })) })) })
  })

  api.post('/documents/:id/comments', async (c) => {
    byUser(c)
    const { text, pick, version } = await c.req.json<{ text?: string; pick?: object; version?: number }>()
    const { doc } = known(await open(c, 'reader'))
    if (pick && version !== undefined && version !== doc.updated_at) throw new ApiError(409, 'OUTDATED', '内容刚刚更新过，请刷新后重新圈选')
    return c.json({ id: library.review.add(doc, text, pick, c.get('viewer').owner).id })
  })
  api.post('/documents/:id/comments/submit', async (c) => {
    byUser(c)
    const { seen } = (await c.req.json().catch(() => ({}))) as { seen?: number }
    return c.json({ submitted: library.review.submit(await find(c), Number(seen) || 0) })
  })
  /** 把飞书文档里的评论取回来，先放进草稿 */
  api.post('/documents/:id/comments/pull', async (c) => {
    byUser(c)
    return c.json({ pulled: await library.pullComments(c.get('viewer'), await find(c)) })
  })
  api.post('/documents/:id/comments/finish', async (c) => {
    byUser(c)
    library.review.finish(await find(c))
    return c.json({ ok: true })
  })
  api.post('/comments/:id/replies', async (c) => {
    const { text } = await c.req.json<{ text?: string }>()
    const { doc, role, comment, can } = await openComment(c)
    const person = c.get('via') === 'web'
    if (person) must(can.reply, comment.state === 'open' ? '已经交给 AI，等它改完再回复' : '这条评论已经关闭')
    else must(role === 'owner', '只有文档的作者可以让 AI 处理评论')
    const { id, state } = library.review.reply(doc, comment, text, person ? c.get('viewer').owner : undefined)
    return c.json({ id, state, remaining: store.comments(doc.id).filter((x) => x.state === 'open').length })
  })
  api.put('/comments/:id', async (c) => {
    byUser(c)
    const { text, closed } = await c.req.json<{ text?: string; closed?: boolean }>()
    const { doc, comment, can } = await openComment(c)
    if (text !== undefined) {
      must(can.edit, '只能修改自己写的评论')
      library.review.edit(doc, comment, text, c.get('viewer').owner)
    } else {
      must(can.manage, '只有文档的作者和写评论的人可以这样做')
      if (closed) library.review.close(comment)
      else library.review.reopen(comment)
    }
    return c.json({ id: comment.id })
  })
  api.delete('/comments/:id', async (c) => {
    byUser(c)
    const { comment, can } = await openComment(c)
    must(can.manage, '只有文档的作者和写评论的人可以删除')
    library.review.remove(comment)
    return c.json({ id: comment.id, deleted: true })
  })

  api.post('/documents/:id/publish', async (c) => {
    const doc = await find(c)
    const body = (await c.req.json().catch(() => ({}))) as { as_new?: boolean; force?: boolean; folder?: string; use?: unknown; choices?: Record<string, unknown>; preview?: boolean }
    const side = (value: unknown): Side | undefined => {
      if (value === undefined || value === 'here' || value === 'feishu') return value
      throw new ApiError(400, 'INVALID_ARGUMENT', `use 不能是「${value}」`, '可选 here（用这里的）、feishu（保留飞书的）')
    }
    const choices: Record<string, Side> = {}
    for (const [id, value] of Object.entries(body.choices ?? {})) choices[id] = side(value) ?? 'feishu'
    const { doc: next, plan } = await library.publish(c.get('viewer'), doc, {
      asNew: body.as_new === true, force: body.force === true, folder: body.folder?.trim(), use: side(body.use), choices, preview: body.preview === true,
    })
    const comments = library.review.counts(doc.id)
    return c.json({ ...summary(next, config.baseUrl), ...(comments ? { comments } : {}), ...(plan ? { plan } : {}) })
  })

  return api
}

export const bearer = (header: string | undefined) => header?.match(/^Bearer (\S+)$/)?.[1]
