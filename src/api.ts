import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import type { Auth, Viewer } from './auth.ts'
import { type Config, isConfigured } from './config.ts'
import type { Comment, Doc, Settings, Store } from './db.ts'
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

export type Env = { Variables: { viewer: Viewer } }

const iso = (ms: number) => (ms ? new Date(ms).toISOString() : null)

export const summary = (d: Doc, baseUrl: string) => ({
  id: d.id,
  title: d.title,
  mode: d.mode,
  ...(d.mode === 'free' ? { style: d.style } : { palette: d.style }),
  web_url: `${baseUrl}/d/${d.id}/`,
  word_count: d.word_count,
  excerpt: d.excerpt,
  created_at: iso(d.created_at),
  updated_at: iso(d.updated_at),
  cloud: {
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
  const find = (viewer: Viewer, id: string): Doc => {
    const doc = store.doc(viewer.owner, id)
    if (!doc) throw new ApiError(404, 'NOT_FOUND', `没有找到文档「${id}」`, '用 aipage list 查看已有文档')
    return doc
  }
  const htmlFrom = async (body: Promise<unknown>) => {
    const { html, ...rest } = ((await body) ?? {}) as Record<string, unknown>
    if (typeof html !== 'string' || !html.trim()) throw new ApiError(400, 'INVALID_ARGUMENT', '缺少 HTML 内容')
    return { html, rest }
  }
  /** 浏览器发出的写请求一定带 Origin，命令行不带 */
  const fromPage = (c: { req: { header: (name: string) => string | undefined } }) => c.req.header('origin') !== undefined
  /** 引用的数据文件的内容，随源码一起送来检查 */
  const dataFrom = (value: unknown): Record<string, string> =>
    value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string')) : {}
  /** files 里带上已有文件的摘要，命令行据此只上传新增和改过的 */
  const saved = (doc: Doc, inspection: Inspection) => {
    const have = new Map(store.assets(doc.id).map((a) => [a.ref, a.file.split('.')[0]]))
    const comments = library.review.counts(doc.id)
    return { ...summary(doc, config.baseUrl), ...(comments ? { comments } : {}), ...verdict(inspection.problems), files: inspection.files.map((ref) => ({ ref, hash: have.get(ref) ?? null })) }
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
    const { doc, inspection } = await library.save(c.get('viewer'), html, { key: typeof rest.key === 'string' ? rest.key : '', data: dataFrom(rest.data) })
    return c.json(saved(doc, inspection))
  })

  api.get('/documents/:id', (c) => {
    const doc = find(c.get('viewer'), c.req.param('id'))
    const { toc, ...inspection } = library.inspect(doc.html, { docId: doc.id })
    return c.json({ ...saved(doc, { ...inspection, toc }), toc })
  })

  api.put('/documents/:id', async (c) => {
    const { html, rest } = await htmlFrom(c.req.json())
    const { doc, inspection } = await library.save(c.get('viewer'), html, { id: c.req.param('id'), data: dataFrom(rest.data) })
    return c.json(saved(doc, inspection))
  })

  api.put('/documents/:id/palette', async (c) => {
    const { palette } = await c.req.json<{ palette?: string }>()
    const doc = await library.setPalette(c.get('viewer'), find(c.get('viewer'), c.req.param('id')), paletteFrom(palette))
    return c.json(summary(doc, config.baseUrl))
  })

  api.put('/documents/:id/style', async (c) => {
    const { style } = await c.req.json<{ style?: string }>()
    const doc = await library.setStyle(c.get('viewer'), find(c.get('viewer'), c.req.param('id')), styleOf(style))
    return c.json(summary(doc, config.baseUrl))
  })

  /** 在飞书文档和自由排版之间切换。lost 是没能带过去的内容 */
  api.post('/documents/:id/mode', async (c) => {
    const { mode, style, palette, use } = await c.req.json<Record<string, unknown>>()
    if (use !== undefined && use !== 'content' && use !== 'layout') throw new ApiError(400, 'INVALID_ARGUMENT', `use 不能是「${use}」`, '可选 content（按现在的内容重新排版）、layout（用原来的版面）')
    const { doc, lost } = await library.switchMode(c.get('viewer'), find(c.get('viewer'), c.req.param('id')), modeOf(mode), { style: styleOf(style), palette: paletteFrom(palette), use })
    return c.json({ ...summary(doc, config.baseUrl), lost })
  })

  // ── 在网页上编辑 ──

  /** 编辑器需要跟着变的部分：目录、问题和字数 */
  const around = (doc: Doc, inspection: Inspection) => ({
    ...summary(doc, config.baseUrl), problems: library.locate(doc, inspection), toc: inspection.toc, toc_html: tocNav(inspection.toc)?.value ?? '',
  })

  api.get('/documents/:id/content', (c) => {
    const doc = find(c.get('viewer'), c.req.param('id'))
    if (doc.mode === 'free') return c.json({ ...summary(doc, config.baseUrl), html: doc.html })
    const { inspection, ...rest } = library.editable(doc)
    return c.json({ ...around(doc, inspection), ...rest })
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
    const { doc, inspection } = await library.saveEdit(c.get('viewer'), find(c.get('viewer'), c.req.param('id')), edit, { base, force: body.force === true, done: body.done === true })
    return c.json(around(doc, inspection))
  })

  /** 把一小段 HTML 换成编辑器里的内容 */
  api.post('/documents/:id/fragment', async (c) => {
    const { html } = await htmlFrom(c.req.json())
    return c.json({ content: library.fragment(find(c.get('viewer'), c.req.param('id')), html) })
  })

  api.post('/highlight', async (c) => {
    const { text, language } = await c.req.json<{ text?: string; language?: string }>()
    return c.json({ html: highlight(String(text ?? ''), LANGUAGES[languageId(String(language ?? '')) ?? 1]?.[1]) })
  })

  api.delete('/documents/:id', async (c) => {
    const doc = find(c.get('viewer'), c.req.param('id'))
    await library.remove(doc)
    return c.json({ id: doc.id, title: doc.title, deleted: true })
  })

  api.get('/documents/:id/source', (c) =>
    c.body(find(c.get('viewer'), c.req.param('id')).html, 200, { 'content-type': 'text/plain; charset=utf-8' }),
  )

  api.get('/documents/:id/export', async (c) => {
    const doc = find(c.get('viewer'), c.req.param('id'))
    const format = c.req.query('format') || 'html'
    if (format !== 'html' && format !== 'md') throw new ApiError(400, 'INVALID_ARGUMENT', `不能导出成「${format}」`, '可选 html、md')
    const { name, type, body } = format === 'md' ? await exportMarkdown(library, doc, config.timeZone) : { name: `${fileTitle(doc)}.html`, type: 'text/html; charset=utf-8', body: await exportHtml(library, doc, c.req.query('lines') === '1') }
    return c.body(body as string | Uint8Array<ArrayBuffer>, 200, {
      'content-type': type,
      'content-disposition': `attachment; filename="document.${name.split('.').pop()}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    })
  })

  api.put('/documents/:id/files', async (c) => {
    const doc = find(c.get('viewer'), c.req.param('id'))
    const { ref, file, size } = await library.saveAsset(doc, c.req.query('ref') ?? '', new Uint8Array(await c.req.arrayBuffer()), !fromPage(c))
    return c.json({ ref, file, size })
  })

  // ── 评论 ──

  const comment = (viewer: Viewer, id: string): Comment => {
    const found = store.comment(viewer.owner, id)
    if (!found) throw new ApiError(404, 'NOT_FOUND', `没有找到评论「${id}」`, '用 aipage comments <文件或 ID> 查看待处理的评论')
    return found
  }
  const byUser = (c: { req: { header: (name: string) => string | undefined } }) => {
    if (!fromPage(c)) throw new ApiError(403, 'USER_ONLY', '提意见、关闭和删除评论，由用户在网页上完成', '改完后用 aipage reply 回复')
  }

  /** 网页取全部评论；agent=1 是命令行取待处理的，hash 是本地文件的摘要 */
  api.get('/documents/:id/comments', (c) => {
    const doc = find(c.get('viewer'), c.req.param('id'))
    const { agent, wait, hash } = c.req.query()
    if (agent !== '1') return c.json({ version: doc.updated_at, agent: library.review.agent(doc), comments: library.review.view(doc) })
    const { finished, tasks } = library.review.tasks(doc, wait === '1')
    const stale = hash && hash !== createHash('sha256').update(doc.html).digest('hex')
    return c.json({ id: doc.id, title: doc.title, web_url: `${config.baseUrl}/d/${doc.id}/`, ...(stale ? { stale: true } : {}), finished, drafts: library.review.counts(doc.id)?.draft ?? 0, comments: tasks.map((t) => ({ ...t, notes: t.notes.map((n) => ({ ...n, at: iso(n.at) })) })) })
  })

  api.post('/documents/:id/comments', async (c) => {
    byUser(c)
    const doc = find(c.get('viewer'), c.req.param('id'))
    const { text, pick, version } = await c.req.json<{ text?: string; pick?: object; version?: number }>()
    if (pick && version !== undefined && version !== doc.updated_at) throw new ApiError(409, 'OUTDATED', '内容刚刚更新过，请刷新后重新圈选')
    return c.json({ id: library.review.add(doc, text, pick).id })
  })
  api.post('/documents/:id/comments/submit', (c) => {
    byUser(c)
    return c.json({ submitted: library.review.submit(find(c.get('viewer'), c.req.param('id'))) })
  })
  /** 把飞书文档里的评论取回来，先放进草稿 */
  api.post('/documents/:id/comments/pull', async (c) => {
    byUser(c)
    return c.json({ pulled: await library.pullComments(c.get('viewer'), find(c.get('viewer'), c.req.param('id'))) })
  })
  api.post('/documents/:id/comments/finish', (c) => {
    byUser(c)
    library.review.finish(find(c.get('viewer'), c.req.param('id')))
    return c.json({ ok: true })
  })
  api.post('/comments/:id/replies', async (c) => {
    const { text } = await c.req.json<{ text?: string }>()
    const { id, doc_id, state } = library.review.reply(comment(c.get('viewer'), c.req.param('id')), text, fromPage(c) ? 'user' : 'ai')
    return c.json({ id, state, remaining: store.comments(doc_id).filter((x) => x.state === 'open').length })
  })
  api.put('/comments/:id', async (c) => {
    byUser(c)
    const found = comment(c.get('viewer'), c.req.param('id'))
    const { text, closed } = await c.req.json<{ text?: string; closed?: boolean }>()
    if (text !== undefined) library.review.edit(found, text)
    else if (closed) library.review.close(found)
    else library.review.reopen(found)
    return c.json({ id: found.id })
  })
  api.delete('/comments/:id', (c) => {
    byUser(c)
    const found = comment(c.get('viewer'), c.req.param('id'))
    library.review.remove(found)
    return c.json({ id: found.id, deleted: true })
  })

  api.post('/documents/:id/publish', async (c) => {
    const doc = find(c.get('viewer'), c.req.param('id'))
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
