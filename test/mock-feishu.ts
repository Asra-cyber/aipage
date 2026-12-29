import { randomUUID } from 'node:crypto'
import { type Context, Hono } from 'hono'
import { DEFAULT_SCOPES } from '../src/feishu/app.ts'

export interface MockOptions {
  /** 访问令牌有效期（秒） */
  expiresIn?: number
  /** 应用已开通的用户权限，默认全部开通 */
  scopes?: string[]
  /** 重定向 URL 是否已登记 */
  redirectReady?: boolean
  /** 用户在飞书确认页上的选择，默认确认 */
  confirm?: 'yes' | 'no' | 'never'
}

export const CLIENT = { id: 'cli_test', secret: 'secret' }
export const ME = 'ou_me'

export interface MockUser {
  open_id: string
  union_id: string
  name: string
  avatar_thumb?: string
}
export const USERS = {
  me: { open_id: ME, union_id: 'on_me', name: '示例用户', avatar_thumb: '' },
  li: { open_id: 'ou_li', union_id: 'on_li', name: '李四', avatar_thumb: 'https://img.test/li.png' },
  wang: { open_id: 'ou_wang', union_id: 'on_wang', name: '王五', avatar_thumb: '' },
} satisfies Record<string, MockUser>

export interface MockBlock {
  block_id: string
  block_type: number
  parent_id: string
  children: string[]
  [body: string]: any
}

export interface MockDoc {
  title: string
  cover: string | null
  folder: string
  revision: number
  blocks: Map<string, MockBlock>
}

/** 参数不合规时返回官方错误码。规则来自开放平台文档，文档没写清的以真实接口的测试结果为准 */
class Rejected extends Error {
  readonly code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}
const check = (ok: unknown, code: number, message: string) => {
  if (!ok) throw new Rejected(code, message)
}

const KEYS: Record<number, string> = {
  2: 'text', 3: 'heading1', 4: 'heading2', 5: 'heading3', 6: 'heading4', 7: 'heading5', 8: 'heading6', 9: 'heading7', 10: 'heading8', 11: 'heading9',
  12: 'bullet', 13: 'ordered', 14: 'code', 17: 'todo', 18: 'bitable', 19: 'callout', 20: 'chat_card', 22: 'divider', 23: 'file', 24: 'grid', 25: 'grid_column',
  26: 'iframe', 27: 'image', 30: 'sheet', 31: 'table', 32: 'table_cell', 33: 'view', 34: 'quote_container', 43: 'board',
}
const TEXTUAL = new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17])
const ELEMENT_FIELDS: Record<string, string[]> = {
  text_run: ['content'], mention_user: ['user_id'], mention_doc: ['token', 'obj_type', 'url'], equation: ['content'],
  reminder: ['create_user_id', 'is_notify', 'is_whole_day', 'expire_time', 'notify_time'],
}

/** 飞书里找不到的文档，引用它的请求整个被拒绝 */
export const GONE_DOC = 'GoneGoneGone'

function checkElements(elements: any[]) {
  check(Array.isArray(elements) && elements.length, 1770001, 'elements 不能为空')
  for (const element of elements) {
    const [[kind, body], ...rest] = Object.entries<any>(element) as [[string, any]]
    check(!rest.length && ELEMENT_FIELDS[kind], 1770001, `未知元素 ${kind}`)
    const { text_element_style: style = {}, ...fields } = body
    check(JSON.stringify(Object.keys(fields).sort()) === JSON.stringify([...ELEMENT_FIELDS[kind]!].sort()), 1770001, `${kind} 的字段不正确：${Object.keys(fields)}`)
    for (const url of [style.link?.url, body.url]) check(!url || /^https?%3A%2F%2F/.test(url), 1770001, `链接没有编码：${url}`)
    check(!style.link || kind === 'text_run', 1770024, '只有文字可以带链接')
    check(kind !== 'mention_doc' || !body.token.startsWith(GONE_DOC), 4000515, 'open api resource not found')
  }
}

const commentIds = (e: any): string[] => Object.values<any>(e)[0]?.text_element_style?.comment_ids ?? []

function checkNesting(type: number, children: MockBlock[]) {
  const types = children.map((c) => c.block_type)
  if (type === 32) check(!types.some((t) => [31, 30, 18].includes(t)), 1770041, '单元格里不能放表格')
  if (type === 25) check(!types.some((t) => [24, 18].includes(t)), 1770041, '分栏里不能放分栏')
  if (type === 19) check(types.every((t) => (TEXTUAL.has(t) && t !== 14) || t === 34), 1770041, '高亮块里只能放文字类内容')
  if (type === 34) check(types.every((t) => TEXTUAL.has(t) || [22, 24, 26, 27, 33].includes(t)), 1770030, '引用里不能放这类内容')
  if (type === 33) check(types.length === 1 && types[0] === 23, 1770030, '视图块里只能放一个附件')
  else check(!types.includes(23), 1770030, '附件必须放在视图块里')
  if ([19, 25, 32].includes(type)) check(types.length, 1770006, '容器不能为空')
}

/** 模拟飞书授权与写接口，仅供测试使用 */
export function mockFeishu(options: MockOptions = {}) {
  const app = new Hono()
  const codes = new Map<string, { challenge: string; redirect: string; user: MockUser }>()
  const access = new Map<string, MockUser>()
  const refresh = new Map<string, MockUser>()
  /** 下一次授权时登录的人 */
  let current: MockUser = USERS.me
  /** 已经离职或不在应用可用范围内的人 */
  const dismissed = new Set<string>()
  const calls: string[] = []
  /** 让指定接口的下一次请求返回限流错误 */
  const throttleOnce = new Set<string>()
  /** 让路径包含某段文字的请求失败 */
  const broken = new Set<string>()

  const docs = new Map<string, MockDoc>()
  const media = new Map<string, { name: string; kind: string; parent: string; data: Uint8Array }>()
  const boards = new Map<string, { code: string; syntax: number }>()
  const sheets = new Map<string, { rows: number; cols: number; values: any[][]; merges: string[]; styles: any[]; frozen: number }>()
  const bases = new Map<string, { fields: any[]; records: any[] }>()
  const replies = new Map<string, unknown>()
  const remarks: { doc: string; comment_id: string; quote: string; is_whole?: boolean; is_solved?: boolean; replies: string[] }[] = []
  let serial = 0
  const newId = (prefix: string) => `${prefix}${String(++serial).padStart(20, '0')}`

  const ok = (data: unknown) => Response.json({ code: 0, msg: 'success', data })
  const fail = (status: number, code: number, msg: string) => Response.json({ code, msg }, { status })
  const scopes = options.scopes ?? DEFAULT_SCOPES
  const TENANT_TOKEN = `t-${randomUUID()}`
  const devices = new Map<string, { asked: number; scope: string }>()
  const registrations: string[] = []
  /** 第一次询问时还在等待，第二次给出结果 */
  const decide = (code: string | undefined) => {
    const device = devices.get(code ?? '')
    const answer = (error: string) => Response.json({ error, error_description: error }, { status: 400 })
    if (!device) return answer('expired_token')
    if (!device.asked++ || options.confirm === 'never') return answer('authorization_pending')
    return options.confirm === 'no' ? answer('access_denied') : null
  }

  // ── 授权 ──
  app.get('/open-apis/authen/v1/authorize', (c) => {
    const q = c.req.query()
    if (options.redirectReady === false) return c.html('错误码：20029 redirect_uri 请求不合法')
    if (q.scope?.split(' ').some((s) => !scopes.includes(s))) return c.html('错误码：20027 应用未开通权限')
    const code = randomUUID()
    codes.set(code, { challenge: q.code_challenge ?? '', redirect: q.redirect_uri ?? '', user: current })
    return c.redirect(`${q.redirect_uri}?code=${code}&state=${encodeURIComponent(q.state ?? '')}`)
  })
  app.post('/oauth/v3/token', async (c) => {
    const f = (await c.req.parseBody()) as Record<string, string>
    const bad = (error_description: string) => Response.json({ code: 20003, error: 'invalid_grant', error_description }, { status: 400 })
    if (f.client_id !== CLIENT.id || f.client_secret !== CLIENT.secret) return bad('client 凭证错误')
    let user = current
    if (f.grant_type === 'authorization_code') {
      const grant = codes.get(f.code ?? '')
      codes.delete(f.code ?? '')
      if (!grant || grant.redirect !== f.redirect_uri) return bad('授权码无效')
      // 真实接口的限制：授权页的 PKCE 只能搭配旧版换令牌接口，新版一律拒绝
      if (grant.challenge || f.code_verifier) return Response.json({ code: 20049, error: 'invalid_grant', error_description: 'PKCE code challenge failed.' }, { status: 400 })
      user = grant.user
    } else if (f.grant_type === 'urn:ietf:params:oauth:grant-type:device_code') {
      const waiting = decide(f.device_code)
      if (waiting) return waiting
    } else {
      const owner = refresh.get(f.refresh_token ?? '')
      if (!owner) return bad('refresh_token 无效或已使用')
      refresh.delete(f.refresh_token!)
      if (dismissed.has(owner.open_id)) return Response.json({ code: 20010, error: 'access_denied', error_description: '用户无应用使用权限' }, { status: 400 })
      user = owner
    }
    const tokens = { access_token: `u-${randomUUID()}`, refresh_token: `r-${randomUUID()}` }
    access.set(tokens.access_token, user)
    refresh.set(tokens.refresh_token, user)
    return c.json({ code: 0, ...tokens, expires_in: options.expiresIn ?? 7200, refresh_token_expires_in: 604800, token_type: 'Bearer' })
  })
  const deviceReply = (c: Context, path: string, scope: string) => {
    const device_code = randomUUID()
    devices.set(device_code, { asked: 0, scope })
    return c.json({ device_code, user_code: 'ABCD', verification_uri: `http://feishu.test${path}`, verification_uri_complete: `http://feishu.test${path}?user_code=ABCD`, expires_in: 600, interval: 5 })
  }
  app.post('/oauth/v1/app/registration', async (c) => {
    const f = (await c.req.parseBody()) as Record<string, string>
    if (f.action === 'begin') {
      check(f.archetype === 'PersonalAgent' && f.auth_method === 'client_secret', 1, '参数不正确')
      registrations.push('begin')
      return deviceReply(c, '/page/launcher', '')
    }
    return decide(f.device_code) ?? c.json({ client_id: CLIENT.id, client_secret: CLIENT.secret, user_info: { open_id: ME, tenant_brand: 'feishu' } })
  })
  app.post('/oauth/v1/device_authorization', async (c) => {
    const f = (await c.req.parseBody()) as Record<string, string>
    const basic = `Basic ${Buffer.from(`${CLIENT.id}:${CLIENT.secret}`).toString('base64')}`
    if (c.req.header('authorization') !== basic || !f.scope?.split(' ').includes('offline_access')) return Response.json({ error: 'invalid_client' }, { status: 400 })
    return deviceReply(c, '/page/cli', f.scope)
  })
  app.post('/open-apis/auth/v3/tenant_access_token/internal', async (c) => {
    const { app_id, app_secret } = await c.req.json<{ app_id: string; app_secret: string }>()
    if (app_id !== CLIENT.id || app_secret !== CLIENT.secret) return Response.json({ code: 10014, msg: 'app secret invalid' })
    return Response.json({ code: 0, msg: 'ok', tenant_access_token: TENANT_TOKEN, expire: 7200 })
  })
  app.get('/open-apis/application/v6/scopes', (c) =>
    c.req.header('authorization') === `Bearer ${TENANT_TOKEN}`
      ? ok({ scopes: scopes.map((scope_name) => ({ scope_name, grant_status: 1 })) })
      : fail(401, 99991663, 'Invalid access token'),
  )

  app.onError((err) => (err instanceof Rejected ? fail(400, err.code, err.message) : fail(500, 1771001, String(err))))
  app.use('/open-apis/*', async (c, next) => {
    const call = `${c.req.method} ${c.req.path.replace(/[a-z]+\d{20}(_\w+)?/g, ':id')}`
    calls.push(call)
    if (!access.has(c.req.header('authorization')?.replace('Bearer ', '') ?? '')) return fail(401, 99991668, 'Invalid access token')
    if (throttleOnce.delete(call)) return fail(400, 99991400, 'request trigger frequency limit')
    if ([...broken].some((b) => call.includes(b))) return fail(400, 1770001, 'invalid param')
    // 相同的 client_token 只执行一次
    const token = c.req.query('client_token')
    if (token && replies.has(token)) return ok(replies.get(token))
    await next()
    if (token && c.res.ok) replies.set(token, ((await c.res.clone().json()) as { data: unknown }).data)
  })
  app.get('/open-apis/authen/v1/user_info', (c) => ok(access.get(c.req.header('authorization')!.replace('Bearer ', ''))))

  // ── 飞书文档 ──
  const docOf = (id: string) => {
    const doc = docs.get(id)
    if (!doc) throw new Rejected(1770002, 'not found')
    return doc
  }

  function createBlock(doc: MockDoc, parent: string, input: any): MockBlock {
    const { block_type: type } = input
    const key = KEYS[type]
    check(key && input[key], 1770001, `块类型 ${type} 缺少内容`)
    const extra = Object.keys(input).filter((k) => !['block_id', 'block_type', 'children', key].includes(k))
    check(!extra.length, 1770001, `多余的字段：${extra}`)
    const block: MockBlock = { block_id: newId('blk'), block_type: type, parent_id: parent, children: [], [key!]: structuredClone(input[key!]) }
    if (TEXTUAL.has(type)) checkElements(block[key!].elements)
    if (type === 26) check(/^https?%3A/.test(block.iframe.component.url), 1770001, '内嵌地址没有编码')
    if (type === 31) check(!block.table.property.merge_info, 1770001, 'merge_info 是只读字段')
    if (type === 43) block.board.token = newId('board')
    if (type === 30) {
      const { row_size: rows, column_size: cols } = block.sheet
      check(rows >= 1 && rows <= 9 && cols >= 1 && cols <= 9, 1770001, '电子表格最多 9 行 9 列')
      const token = newId('sheet')
      sheets.set(token, { rows, cols, values: [], merges: [], styles: [], frozen: 0 })
      block.sheet = { token: `${token}_s1` }
    }
    if (type === 18) {
      const token = newId('base')
      bases.set(token, {
        fields: [{ field_id: 'fld0', field_name: '文本', type: 1, is_primary: true }, { field_id: 'fld1', field_name: '单选', type: 3 }],
        records: Array.from({ length: 3 }, (_, i) => ({ record_id: `rec${i}`, fields: {} })),
      })
      block.bitable = { token: `${token}_t1` }
    }
    doc.blocks.set(block.block_id, block)
    return block
  }

  app.post('/open-apis/docx/v1/documents', async (c) => {
    const { title, folder_token = '' } = await c.req.json<{ title: string; folder_token?: string }>()
    check(title?.length >= 1 && title.length <= 800, 1770001, '标题长度不正确')
    const id = newId('doc')
    docs.set(id, { title, cover: null, folder: folder_token, revision: 1, blocks: new Map([[id, { block_id: id, block_type: 1, parent_id: '', children: [] }]]) })
    return ok({ document: { document_id: id, revision_id: 1, title } })
  })
  app.get('/open-apis/docx/v1/documents/:doc', (c) => {
    const doc = docOf(c.req.param('doc'))
    return ok({ document: { document_id: c.req.param('doc'), revision_id: doc.revision, title: doc.title, ...(doc.cover ? { cover: { token: doc.cover } } : {}) } })
  })
  app.patch('/open-apis/docx/v1/documents/:doc', async (c) => {
    const doc = docOf(c.req.param('doc'))
    const { cover } = (await c.req.json<{ update_cover: { cover: { token: string } | null } }>()).update_cover
    check(!cover || media.get(cover.token)?.parent === c.req.param('doc'), 1770013, 'relation mismatch')
    doc.cover = cover?.token ?? null
    doc.revision++
    return ok({})
  })
  app.get('/open-apis/docx/v1/documents/:doc/blocks', (c) => {
    const doc = docOf(c.req.param('doc'))
    const items = [...doc.blocks.values()].map((b) => shown(doc, b))
    const start = Number(c.req.query('page_token') ?? 0)
    const end = start + 50 // 小分页，确保翻页逻辑被覆盖
    return ok({ items: items.slice(start, end), has_more: end < items.length, page_token: String(end) })
  })

  app.post('/open-apis/docx/v1/documents/:doc/blocks/:block/descendant', async (c) => {
    const doc = docOf(c.req.param('doc'))
    const parent = doc.blocks.get(c.req.param('block'))
    const { children_id: roots, descendants, index } = await c.req.json<{ children_id: string[]; descendants: any[]; index: number }>()
    check(parent, 1770002, '父块不存在')
    check(index >= -1 && index <= parent!.children.length, 1770001, `插入位置不正确：${index}`)
    check(roots.length >= 1 && roots.length <= 1000 && descendants.length <= 1000, 1770007, '超过 1000 个块')
    const byId = new Map(descendants.map((d) => [d.block_id, d]))
    check(byId.size === descendants.length, 1770019, '临时 ID 重复')
    const count = (type: number) => descendants.filter((d) => d.block_type === type).length
    check(count(27) <= 20 && count(43) <= 5 && count(30) <= 5 && count(18) <= 5, 1770035, '单次资源数量超限')

    const relations: object[] = []
    const visit = (id: string, parentId: string): MockBlock => {
      const input = byId.get(id)
      check(input, 1770006, `缺少块 ${id}`)
      byId.delete(id)
      const block = createBlock(doc, parentId, input)
      const kids = (input.children as string[]).map((k) => visit(k, block.block_id))
      block.children = kids.map((k) => k.block_id)
      checkNesting(block.block_type, kids)
      if (block.block_type === 31) {
        const { row_size, column_size } = block.table.property
        check(kids.length === row_size * column_size && kids.every((k) => k.block_type === 32), 1770006, '单元格数量不对')
      }
      if (block.block_type === 24) {
        check(kids.length === block.grid.column_size && kids.length >= 2 && kids.length <= 5 && kids.every((k) => k.block_type === 25), 1770012, '分栏列数不对')
        check(kids.reduce((n, k) => n + k.grid_column.width_ratio, 0) === 100, 1770001, '列宽合计不是 100')
      }
      relations.push({ temporary_block_id: id, block_id: block.block_id })
      return block
    }
    const created = roots.map((id) => visit(id, parent!.block_id))
    check(!byId.size, 1770006, '有块没有挂到任何父块上')
    parent!.children.splice(index === -1 ? parent!.children.length : index, 0, ...created.map((b) => b.block_id))
    checkNesting(parent!.block_type, parent!.children.map((id) => doc.blocks.get(id)!))
    doc.revision++
    return ok({ children: created, document_revision_id: doc.revision, block_id_relations: relations })
  })

  app.post('/open-apis/docx/v1/documents/:doc/blocks/:block/children', async (c) => {
    const doc = docOf(c.req.param('doc'))
    const parent = doc.blocks.get(c.req.param('block'))!
    const { index, children } = await c.req.json<{ index: number; children: any[] }>()
    const created = children.map((input) => createBlock(doc, parent.block_id, input))
    parent.children.splice(index, 0, ...created.map((b) => b.block_id))
    doc.revision++
    return ok({ children: created })
  })
  app.delete('/open-apis/docx/v1/documents/:doc/blocks/:block/children/batch_delete', async (c) => {
    const doc = docOf(c.req.param('doc'))
    const parent = doc.blocks.get(c.req.param('block'))!
    const { start_index: start, end_index: end } = await c.req.json<{ start_index: number; end_index: number }>()
    check(start >= 0 && end > start && end <= parent.children.length, 1770001, '删除范围不正确')
    const drop = (id: string) => {
      doc.blocks.get(id)!.children.forEach(drop)
      doc.blocks.delete(id)
    }
    parent.children.splice(start, end - start).forEach(drop)
    check(![19, 25, 32].includes(parent.block_type) || parent.children.length, 1770006, '容器不能为空')
    doc.revision++
    return ok({ document_revision_id: doc.revision })
  })

  function changeTable(doc: MockDoc, block: MockBlock, action: string, body: any) {
    const p = block.table.property
    const cell = (): string => {
      const made: MockBlock = { block_id: newId('blk'), block_type: 32, parent_id: block.block_id, children: [], table_cell: {} }
      const blank: MockBlock = { block_id: newId('blk'), block_type: 2, parent_id: made.block_id, children: [], text: { elements: [{ text_run: { content: '' } }], style: {} } }
      made.children.push(blank.block_id)
      doc.blocks.set(made.block_id, made)
      doc.blocks.set(blank.block_id, blank)
      return made.block_id
    }
    const drop = (id: string) => {
      doc.blocks.get(id)!.children.forEach(drop)
      doc.blocks.delete(id)
    }
    const rows = Array.from({ length: p.row_size }, (_, r) => block.children.slice(r * p.column_size, (r + 1) * p.column_size))
    if (action === 'insert_table_row') {
      check(body.row_index >= -1 && body.row_index < p.row_size, 1770001, '行号不正确')
      rows.splice(body.row_index === -1 ? rows.length : body.row_index, 0, Array.from({ length: p.column_size }, cell))
    } else if (action === 'insert_table_column') {
      check(body.column_index >= -1 && body.column_index < p.column_size, 1770001, '列号不正确')
      const at = body.column_index === -1 ? p.column_size : body.column_index
      for (const row of rows) row.splice(at, 0, cell())
      p.column_width.splice(at, 0, 100)
    } else if (action === 'delete_table_rows') {
      check(body.row_start_index < body.row_end_index && body.row_end_index <= p.row_size && body.row_end_index - body.row_start_index < p.row_size, 1770001, '删除的行不正确')
      rows.splice(body.row_start_index, body.row_end_index - body.row_start_index).flat().forEach(drop)
    } else if (action === 'delete_table_columns') {
      check(body.column_start_index < body.column_end_index && body.column_end_index <= p.column_size, 1770001, '删除的列不正确')
      const n = body.column_end_index - body.column_start_index
      for (const row of rows) row.splice(body.column_start_index, n).forEach(drop)
      p.column_width.splice(body.column_start_index, n)
    } else if (body.column_index !== undefined) {
      check(body.column_width >= 50 && body.column_index < p.column_size, 1770001, '列宽不正确')
      p.column_width[body.column_index] = body.column_width
    } else Object.assign(p, body)
    block.children = rows.flat()
    p.row_size = rows.length
    p.column_size = rows[0]!.length
  }

  /** 真实接口返回时会补上默认值，加过评论的文字会带上评论 ID */
  function shown(doc: MockDoc, block: MockBlock) {
    const out = structuredClone(block) as any
    const key = block.block_type === 1 ? 'page' : KEYS[block.block_type]!
    if (block.block_type === 1) out.page = { elements: [{ text_run: { content: doc.title } }], style: { align: 1 } }
    if (out[key]?.elements) {
      for (const e of out[key].elements) {
        const body = Object.values<any>(e)[0]
        body.text_element_style = { bold: false, italic: false, strikethrough: false, underline: false, inline_code: false, ...body.text_element_style }
      }
      out[key].style = { align: 1, ...(block.block_type === 1 ? {} : { folded: false }), ...out[key].style }
      const ids = [...new Set(out[key].elements.flatMap((e: any) => commentIds(e)))]
      if (ids.length) out.comment_ids = ids
    }
    if (block.block_type === 31) {
      const { column_size: cols } = block.table.property
      out.table.property.merge_info = block.children.map((_, i) => {
        const m = (block.merges ?? []).find(([r, , c]: number[]) => r! * cols + c! === i)
        return m ? { row_span: m[1] - m[0], col_span: m[3] - m[2] } : { row_span: 1, col_span: 1 }
      })
    }
    delete out.merges
    if (!out.children.length) delete out.children
    return out
  }

  function update(doc: MockDoc, id: string, request: any) {
    const block = doc.blocks.get(id)
    check(block, 1770002, `块不存在：${id}`)
    const [[action, body]] = Object.entries<any>(request).filter(([k]) => k !== 'block_id') as [[string, any]]
    if (action === 'update_text_elements' || action === 'update_text') {
      checkElements(body.elements)
      const now = block!.block_type === 1 ? [] : block![KEYS[block!.block_type]!].elements
      const allowed = new Set(now.flatMap((e: any) => commentIds(e)))
      check(body.elements.every((e: any) => commentIds(e).every((x) => allowed.has(x))), 1770001, '只能使用这个块里已有的评论')
      if (action === 'update_text') {
        const names: Record<number, string> = { 1: 'align', 2: 'done', 3: 'folded', 4: 'language', 5: 'wrap', 6: 'background_color', 7: 'indentation_level' }
        check(body.fields.length && body.fields.every((f: number) => names[f] && body.style[names[f]] !== undefined), 1770001, '样式字段不正确')
        check(!body.fields.includes(3) || block!.children.length, 1770024, '没有子块的内容不能折叠')
        for (const f of body.fields) (block![KEYS[block!.block_type]!].style ??= {})[names[f]!] = body.style[names[f]!]
      }
      if (block!.block_type === 1) doc.title = body.elements[0].text_run.content
      else block![KEYS[block!.block_type]!].elements = body.elements
    } else if (action === 'replace_image' || action === 'replace_file') {
      const kind = action === 'replace_image' ? 'image' : 'file'
      const file = media.get(body.token)
      check(block!.block_type === (kind === 'image' ? 27 : 23), 1770025, '块类型不匹配')
      check(file && file.parent === id && file.kind === `docx_${kind}`, 1770013, 'relation mismatch')
      Object.assign(block![kind], body, kind === 'file' ? { name: file!.name } : {})
    } else if (action === 'merge_table_cells') {
      check(block!.block_type === 31, 1770025, '不是表格')
      const { row_size, column_size } = block!.table.property
      check(body.row_end_index <= row_size && body.column_end_index <= column_size, 1770026, '越界')
      ;(block!.merges ??= []).push([body.row_start_index, body.row_end_index, body.column_start_index, body.column_end_index])
    } else if (action === 'update_grid_column_width_ratio') {
      check(body.width_ratios.length === block!.children.length && body.width_ratios.reduce((a: number, b: number) => a + b, 0) === 100, 1770001, '列宽比例不正确')
      block!.children.forEach((k, i) => (doc.blocks.get(k)!.grid_column.width_ratio = body.width_ratios[i]))
    } else if (['insert_table_row', 'insert_table_column', 'delete_table_rows', 'delete_table_columns', 'update_table_property'].includes(action)) {
      check(block!.block_type === 31, 1770025, '不是表格')
      changeTable(doc, block!, action, body)
    } else check(false, 1770001, `未知操作 ${action}`)
    doc.revision++
  }
  app.patch('/open-apis/docx/v1/documents/:doc/blocks/batch_update', async (c) => {
    const { requests } = await c.req.json<{ requests: any[] }>()
    check(requests.length && requests.length <= 200 && new Set(requests.map((r) => r.block_id)).size === requests.length, 1770001, '同一个块不能重复更新')
    for (const r of requests) update(docOf(c.req.param('doc')), r.block_id, r)
    return ok({})
  })
  app.patch('/open-apis/docx/v1/documents/:doc/blocks/:block', async (c) => {
    update(docOf(c.req.param('doc')), c.req.param('block'), await c.req.json())
    return ok({})
  })

  app.get('/open-apis/drive/v1/files/:doc/comments', (c) => {
    if (!scopes.includes('docs:document.comment:read')) return fail(400, 99991679, 'no permission')
    const whole = c.req.query('is_whole') === 'true'
    const items = remarks.filter((r) => r.doc === c.req.param('doc') && Boolean(r.is_whole) === whole && !r.is_solved).map(({ doc: _, replies, ...r }) => ({ ...r, reply_list: { replies: replies.map((text) => ({ user_id: ME, create_time: 1_700_000_000, content: { elements: [{ type: 'text_run', text_run: { text } }] } })) } }))
    return ok({ items, has_more: false })
  })
  app.post('/open-apis/drive/v1/metas/batch_query', async (c) => {
    const { request_docs } = await c.req.json<{ request_docs: { doc_token: string }[] }>()
    const [gone, found] = [true, false].map((x) => request_docs.filter((d) => d.doc_token.startsWith(GONE_DOC) === x))
    return ok({ metas: found!.map((d) => ({ doc_token: d.doc_token, url: `https://example.feishu.cn/docx/${d.doc_token}` })), failed_list: gone!.map((d) => ({ token: d.doc_token, code: 970005 })) })
  })
  app.post('/open-apis/drive/v1/medias/upload_all', async (c) => {
    const f = await c.req.parseBody()
    const data = new Uint8Array(await (f.file as File).arrayBuffer())
    check(data.byteLength === Number(f.size) && data.byteLength <= 20 * 1024 * 1024, 1061002, '大小不一致')
    const { drive_route_token: owner } = JSON.parse(String(f.extra))
    check(docOf(owner).blocks.has(String(f.parent_node)), 1061044, 'parent node not exist')
    const token = newId('file')
    media.set(token, { name: String(f.file_name), kind: String(f.parent_type), parent: String(f.parent_node), data })
    return ok({ file_token: token })
  })

  const uploads = new Map<string, { info: any; parts: Uint8Array[] }>()
  app.post('/open-apis/drive/v1/medias/upload_prepare', async (c) => {
    const info = await c.req.json<any>()
    const id = newId('upload')
    uploads.set(id, { info, parts: [] })
    return ok({ upload_id: id, block_size: 4 * 1024 * 1024, block_num: Math.ceil(info.size / (4 * 1024 * 1024)) })
  })
  app.post('/open-apis/drive/v1/medias/upload_part', async (c) => {
    const f = await c.req.parseBody()
    const data = new Uint8Array(await (f.file as File).arrayBuffer())
    check(data.byteLength === Number(f.size), 1061002, '分片大小不一致')
    uploads.get(String(f.upload_id))!.parts[Number(f.seq)] = data
    return ok({})
  })
  app.post('/open-apis/drive/v1/medias/upload_finish', async (c) => {
    const { upload_id, block_num } = await c.req.json<{ upload_id: string; block_num: number }>()
    const { info, parts } = uploads.get(upload_id)!
    const data = new Uint8Array(Buffer.concat(parts))
    check(parts.length === block_num && data.byteLength === info.size, 1061002, '分片不完整')
    const token = newId('file')
    media.set(token, { name: info.file_name, kind: info.parent_type, parent: info.parent_node, data })
    return ok({ file_token: token })
  })

  // ── 画板、电子表格、多维表格 ──
  app.post('/open-apis/board/v1/whiteboards/:id/nodes/plantuml', async (c) => {
    const body = await c.req.json<{ plant_uml_code: string; syntax_type: number }>()
    if (body.plant_uml_code.includes('语法错误')) return fail(400, 2890002, 'invalid arg')
    boards.set(c.req.param('id'), { code: body.plant_uml_code, syntax: body.syntax_type })
    return ok({ node_id: 't1:1' })
  })

  const sheetPath = '/open-apis/sheets/v2/spreadsheets/:id'
  app.post(`${sheetPath}/dimension_range`, async (c) => {
    const { dimension: d } = await c.req.json<any>()
    sheets.get(c.req.param('id'))![d.majorDimension === 'ROWS' ? 'rows' : 'cols'] += d.length
    return ok({})
  })
  app.put(`${sheetPath}/dimension_range`, () => ok({}))
  app.put(`${sheetPath}/values`, async (c) => {
    const { valueRange: v } = await c.req.json<any>()
    const sheet = sheets.get(c.req.param('id'))!
    check(v.values.length <= sheet.rows && v.values[0].length <= sheet.cols, 90202, '超出表格范围')
    sheet.values = v.values
    return ok({ updatedRange: v.range })
  })
  app.get(`${sheetPath}/values/:range`, (c) => ok({ valueRange: { values: sheets.get(c.req.param('id'))!.values } }))
  app.post(`${sheetPath}/merge_cells`, async (c) => {
    sheets.get(c.req.param('id'))!.merges.push((await c.req.json<any>()).range)
    return ok({})
  })
  app.put(`${sheetPath}/styles_batch_update`, async (c) => {
    sheets.get(c.req.param('id'))!.styles = (await c.req.json<any>()).data
    return ok({})
  })
  app.post(`${sheetPath}/sheets_batch_update`, async (c) => {
    sheets.get(c.req.param('id'))!.frozen = (await c.req.json<any>()).requests[0].updateSheet.properties.frozenRowCount
    return ok({})
  })

  const table = '/open-apis/bitable/v1/apps/:app/tables/t1'
  const baseOf = (id: string) => bases.get(id)!
  app.get(`${table}/fields`, (c) => ok({ items: baseOf(c.req.param('app')).fields, has_more: false }))
  app.post(`${table}/fields`, async (c) => {
    const field = await c.req.json<any>()
    const base = baseOf(c.req.param('app'))
    if (base.fields.some((f) => f.field_name === field.field_name)) return fail(200, 1254014, 'FieldNameDuplicated')
    base.fields.push({ field_id: newId('fld'), ...field })
    return ok({ field })
  })
  app.put(`${table}/fields/:field`, async (c) => {
    Object.assign(baseOf(c.req.param('app')).fields.find((f) => f.field_id === c.req.param('field')), await c.req.json())
    return ok({})
  })
  app.delete(`${table}/fields/:field`, (c) => {
    const base = baseOf(c.req.param('app'))
    const field = base.fields.find((f) => f.field_id === c.req.param('field'))
    if (field.is_primary) return fail(400, 1254046, '索引列不能删除')
    base.fields.splice(base.fields.indexOf(field), 1)
    return ok({ deleted: true })
  })
  app.post(`${table}/records/search`, (c) => ok({ items: baseOf(c.req.param('app')).records, has_more: false }))
  app.post(`${table}/records/batch_delete`, async (c) => {
    const { records } = await c.req.json<{ records: string[] }>()
    const base = baseOf(c.req.param('app'))
    base.records = base.records.filter((r) => !records.includes(r.record_id))
    return ok({})
  })
  app.post(`${table}/records/batch_create`, async (c) => {
    const { records } = await c.req.json<{ records: any[] }>()
    const base = baseOf(c.req.param('app'))
    const names = new Set(base.fields.map((f) => f.field_name))
    for (const r of records) if (Object.keys(r.fields).some((k) => !names.has(k))) return fail(200, 1254045, 'FieldNameNotFound')
    base.records.push(...records.map((r) => ({ record_id: newId('rec'), ...r })))
    return ok({})
  })

  return {
    app, registrations, remarks, calls, throttleOnce, broken, docs, media, boards, sheets, bases,
    /** 按阅读顺序列出文档里的块 */
    outline(id: string): MockBlock[] {
      const doc = docs.get(id)!
      const walk = (block: string): MockBlock[] => {
        const b = doc.blocks.get(block)!
        return [b, ...b.children.flatMap(walk)]
      }
      return walk(id).slice(1)
    },
    /** 模拟有人在飞书里评论某段文字 */
    comment(doc: string, block: string, words: string, text = '意见'): string {
      const target = docs.get(doc)!.blocks.get(block)!
      const body = target[KEYS[target.block_type]!]
      const from = body.elements.map((e: any) => e.text_run?.content ?? '□').join('').indexOf(words)
      const to = from + words.length
      const id = newId('comment')
      remarks.push({ doc, comment_id: id, quote: words, replies: [text] })
      let at = 0
      body.elements = body.elements.flatMap((e: any) => {
        const text: string = e.text_run?.content ?? '□'
        const start = at
        at += text.length
        if (at <= from || start >= to || !e.text_run) return [e]
        const style = e.text_run.text_element_style
        const cuts = [start, Math.max(start, from), Math.min(at, to), at]
        return cuts.slice(0, -1).flatMap((cut, i) => (cuts[i + 1]! > cut
          ? [{ text_run: { content: text.slice(cut - start, cuts[i + 1]! - start), text_element_style: { ...style, ...(i === 1 ? { comment_ids: [...(style?.comment_ids ?? []), id] } : {}) } } }]
          : []))
      })
      docs.get(doc)!.revision++
      return id
    },
    /** 对图片这类没有文字的块评论 */
    commentOn(doc: string, block: string, text = '意见') {
      const id = newId('comment')
      remarks.push({ doc, comment_id: id, quote: '[图片]', replies: [text] })
      ;(docs.get(doc)!.blocks.get(block)!.comment_ids ??= []).push(id)
    },
    /** 每条评论现在标在哪些文字上 */
    comments(doc: string): Record<string, string> {
      const out: Record<string, string> = {}
      for (const b of docs.get(doc)!.blocks.values()) for (const e of b[KEYS[b.block_type]!]?.elements ?? []) for (const id of commentIds(e)) out[id] = (out[id] ?? '') + (e.text_run?.content ?? '□')
      return out
    },
    /** 模拟有人在飞书里直接修改 */
    edit(doc: string, change: (blocks: Map<string, MockBlock>) => void) {
      change(docs.get(doc)!.blocks)
      docs.get(doc)!.revision++
    },
    expireAccess: () => access.clear(),
    revoke: () => (access.clear(), refresh.clear()),
    /** 之后授权登录的是这个人 */
    signIn: (user: MockUser) => void (current = user),
    /** 离职，或者移出应用的可用范围 */
    dismiss: (user: MockUser) => void dismissed.add(user.open_id),
  }
}
