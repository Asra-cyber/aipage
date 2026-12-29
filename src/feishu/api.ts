import { randomUUID } from 'node:crypto'
import type { Diagram } from '../format/types.ts'
import type { FeishuHttp } from './http.ts'

const seg = encodeURIComponent
const MEDIAS = '/open-apis/drive/v1/medias'
/** 「上传素材」接口的单次上限 */
const SINGLE_UPLOAD_BYTES = 20 * 1024 * 1024
/** svg 没有写在开放平台文档里，来自飞书官方命令行工具 larksuite/cli */
const SYNTAX: Record<Diagram['syntax'], number> = { plantuml: 1, mermaid: 2, svg: 3 }

/** 引用文档时的类型编号 → 查询文档信息时的类型名称 */
const DOC_KINDS: Record<number, string> = { 1: 'doc', 3: 'sheet', 8: 'bitable', 11: 'mindnote', 12: 'file', 15: 'slides', 16: 'wiki', 22: 'docx' }

/** 接口返回的块，只声明用得到的字段 */
export interface RemoteBlock {
  block_id: string
  block_type: number
  parent_id?: string
  children?: string[]
  comment_ids?: string[]
  board?: { token?: string }
  sheet?: { token?: string }
  bitable?: { token?: string }
}

export interface RemoteComment {
  comment_id: string
  is_solved?: boolean
  is_whole?: boolean
  /** 圈中的原文 */
  quote?: string
  reply_list?: {
    replies?: { user_id?: string; create_time?: number; content?: { elements?: { type: string; text_run?: { text?: string }; docs_link?: { url?: string } }[] } }[]
  }
}

interface Page<T> {
  items?: T[]
  has_more?: boolean
  page_token?: string
}

export interface FieldSpec {
  field_name: string
  type: number
  ui_type?: string
  property?: object
}

/** 以登录用户身份写入飞书文档。每个写操作带 client_token，重试不会重复写入 */
export class FeishuApi {
  private readonly http: FeishuHttp
  constructor(http: FeishuHttp) {
    this.http = http
  }

  private async all<T>(fetchPage: (pageToken?: string) => Promise<Page<T>>): Promise<T[]> {
    const items: T[] = []
    let token: string | undefined
    do {
      const page = await fetchPage(token)
      items.push(...(page.items ?? []))
      token = page.has_more ? page.page_token : undefined
    } while (token)
    return items
  }

  // ── 文档 ──

  async createDocument(title: string, folder?: string): Promise<string> {
    const data = await this.http.json<{ document: { document_id: string } }>('POST', '/open-apis/docx/v1/documents', {}, { title, folder_token: folder })
    return data.document.document_id
  }

  async document(doc: string): Promise<{ revision: number; hasCover: boolean }> {
    const data = await this.http.json<{ document: { revision_id: number; cover?: { token?: string } } }>('GET', `/open-apis/docx/v1/documents/${seg(doc)}`)
    return { revision: data.document.revision_id, hasCover: Boolean(data.document.cover?.token) }
  }

  async setTitle(doc: string, title: string) {
    await this.http.json('PATCH', `${this.blockPath(doc, doc)}`, edit(), { update_text_elements: { elements: [{ text_run: { content: title } }] } })
  }

  /** token 为 null 时去掉封面 */
  async setCover(doc: string, token: string | null) {
    await this.http.json('PATCH', `/open-apis/docx/v1/documents/${seg(doc)}`, edit(), { update_cover: { cover: token && { token } } })
  }

  blocks(doc: string): Promise<RemoteBlock[]> {
    return this.all((page_token) =>
      this.http.json('GET', `/open-apis/docx/v1/documents/${seg(doc)}/blocks`, { page_size: 500, page_token, document_revision_id: -1 }),
    )
  }

  /** 在 index 处创建有父子关系的一批块，-1 表示放在末尾。返回临时 ID → 实际 ID */
  async createDescendants(doc: string, parent: string, children: string[], descendants: object[], index = -1): Promise<Map<string, string>> {
    const data = await this.http.json<{ block_id_relations?: { temporary_block_id: string; block_id: string }[] }>(
      'POST', `${this.blockPath(doc, parent)}/descendant`, { ...edit(), user_id_type: 'open_id' }, { index, children_id: children, descendants },
    )
    return new Map((data.block_id_relations ?? []).map((r) => [r.temporary_block_id, r.block_id]))
  }

  async createBlock(doc: string, parent: string, index: number, block: object): Promise<string> {
    const data = await this.http.json<{ children: { block_id: string }[] }>('POST', `${this.blockPath(doc, parent)}/children`, edit(), { index, children: [block] })
    return data.children[0]!.block_id
  }

  /** 每个请求里同一个块只能出现一次 */
  async updateBlocks(doc: string, requests: { block_id: string }[]) {
    for (let i = 0; i < requests.length; i += 200) {
      await this.http.json('PATCH', `/open-apis/docx/v1/documents/${seg(doc)}/blocks/batch_update`, { ...edit(), user_id_type: 'open_id' }, { requests: requests.slice(i, i + 200) })
    }
  }

  /** 删除 [start, end) 范围内的子块 */
  async deleteChildren(doc: string, parent: string, start: number, end: number) {
    if (end > start) await this.http.json('DELETE', `${this.blockPath(doc, parent)}/children/batch_delete`, edit(), { start_index: start, end_index: end })
  }

  private blockPath = (doc: string, block: string) => `/open-apis/docx/v1/documents/${seg(doc)}/blocks/${seg(block)}`

  /** 带企业域名的文档链接 */
  async documentUrl(doc: string): Promise<string | undefined> {
    const data = await this.http.json<{ metas?: { url?: string }[] }>('POST', '/open-apis/drive/v1/metas/batch_query', {}, { request_docs: [{ doc_token: doc, doc_type: 'docx' }], with_url: true })
    return data.metas?.[0]?.url
  }

  /** 这些飞书文档里找不到或打不开的，返回它们的 token */
  async missingDocuments(docs: { token: string; obj_type: number }[]): Promise<Set<string>> {
    const missing = new Set<string>()
    for (let i = 0; i < docs.length; i += 200) {
      const request_docs = docs.slice(i, i + 200).map((d) => ({ doc_token: d.token, doc_type: DOC_KINDS[d.obj_type] }))
      const data = await this.http.json<{ failed_list?: { token: string }[] }>('POST', '/open-apis/drive/v1/metas/batch_query', {}, { request_docs })
      for (const f of data.failed_list ?? []) missing.add(f.token)
    }
    return missing
  }

  /** parent 是图片块或附件块的 ID；上传封面时是文档 ID。超过 20 MB 时分片上传 */
  async uploadMedia(kind: 'docx_image' | 'docx_file', doc: string, parent: string, name: string, data: Uint8Array): Promise<string> {
    const fields = { file_name: name.slice(-250), parent_type: kind, parent_node: parent, size: data.byteLength, extra: JSON.stringify({ drive_route_token: doc }) }
    if (data.byteLength <= SINGLE_UPLOAD_BYTES) {
      return (await this.http.upload<{ file_token: string }>(`${MEDIAS}/upload_all`, () => multipart(fields, data, name))).file_token
    }
    const plan = await this.http.json<{ upload_id: string; block_size: number; block_num: number }>('POST', `${MEDIAS}/upload_prepare`, {}, fields)
    for (let seq = 0; seq < plan.block_num; seq++) {
      const part = data.subarray(seq * plan.block_size, (seq + 1) * plan.block_size)
      await this.http.upload(`${MEDIAS}/upload_part`, () => multipart({ upload_id: plan.upload_id, seq, size: part.byteLength }, part, name))
    }
    const done = await this.http.json<{ file_token: string }>('POST', `${MEDIAS}/upload_finish`, {}, { upload_id: plan.upload_id, block_num: plan.block_num })
    return done.file_token
  }

  // ── 评论 ──

  /** 还没有解决的评论，包括对全文的评论 */
  async comments(doc: string): Promise<RemoteComment[]> {
    const fetch = (is_whole: boolean) =>
      this.all<RemoteComment>((page_token) => this.http.json('GET', `/open-apis/drive/v1/files/${seg(doc)}/comments`, { file_type: 'docx', is_solved: 'false', is_whole: String(is_whole), user_id_type: 'open_id', page_size: 100, page_token }))
    const found = [...(await fetch(false)), ...(await fetch(true))]
    return [...new Map(found.map((c) => [c.comment_id, c])).values()].filter((c) => !c.is_solved)
  }

  // ── 画板 ──

  async drawDiagram(board: string, { syntax, code }: Diagram) {
    await this.http.json('POST', `/open-apis/board/v1/whiteboards/${seg(board)}/nodes/plantuml`, { client_token: randomUUID() }, {
      plant_uml_code: code, syntax_type: SYNTAX[syntax], style_type: 1, diagram_type: 0,
    })
  }

  // ── 电子表格 ──

  private sheet = (book: string, action: string) => `/open-apis/sheets/v2/spreadsheets/${seg(book)}/${action}`

  /** 表格里现在的内容，公式按原文返回 */
  async sheetValues(book: string, sheetId: string): Promise<unknown[][]> {
    const data = await this.http.json<{ valueRange?: { values?: unknown[][] } }>('GET', this.sheet(book, `values/${seg(sheetId)}`), { valueRenderOption: 'Formula' })
    return data.valueRange?.values ?? []
  }

  async addSheetSize(book: string, sheetId: string, majorDimension: 'ROWS' | 'COLUMNS', length: number) {
    if (length > 0) await this.http.json('POST', this.sheet(book, 'dimension_range'), {}, { dimension: { sheetId, majorDimension, length } })
  }

  async writeSheet(book: string, range: string, values: unknown[][]) {
    await this.http.json('PUT', this.sheet(book, 'values'), {}, { valueRange: { range, values } })
  }

  async mergeSheet(book: string, range: string) {
    await this.http.json('POST', this.sheet(book, 'merge_cells'), {}, { range, mergeType: 'MERGE_ALL' })
  }

  async styleSheet(book: string, data: { ranges: string[]; style: object }[]) {
    if (data.length) await this.http.json('PUT', this.sheet(book, 'styles_batch_update'), {}, { data })
  }

  /** index 从 1 开始 */
  async setColumnWidth(book: string, sheetId: string, index: number, fixedSize: number) {
    await this.http.json('PUT', this.sheet(book, 'dimension_range'), {}, {
      dimension: { sheetId, majorDimension: 'COLUMNS', startIndex: index, endIndex: index }, dimensionProperties: { fixedSize },
    })
  }

  async freezeRows(book: string, sheetId: string, frozenRowCount: number) {
    await this.http.json('POST', this.sheet(book, 'sheets_batch_update'), {}, { requests: [{ updateSheet: { properties: { sheetId, frozenRowCount } } }] })
  }

  // ── 多维表格 ──

  private table = (app: string, table: string, rest: string) => `/open-apis/bitable/v1/apps/${seg(app)}/tables/${seg(table)}/${rest}`

  fields(app: string, table: string): Promise<{ field_id: string; is_primary?: boolean }[]> {
    return this.all((page_token) => this.http.json('GET', this.table(app, table, 'fields'), { page_size: 100, page_token }))
  }

  async createField(app: string, table: string, field: FieldSpec) {
    await this.http.json('POST', this.table(app, table, 'fields'), { client_token: randomUUID() }, field)
  }

  async updateField(app: string, table: string, id: string, field: FieldSpec) {
    await this.http.json('PUT', this.table(app, table, `fields/${seg(id)}`), {}, field)
  }

  async deleteField(app: string, table: string, id: string) {
    await this.http.json('DELETE', this.table(app, table, `fields/${seg(id)}`))
  }

  async recordIds(app: string, table: string): Promise<string[]> {
    const items = await this.all<{ record_id: string }>((page_token) =>
      this.http.json('POST', this.table(app, table, 'records/search'), { page_size: 500, page_token }, {}),
    )
    return items.map((r) => r.record_id)
  }

  /** 现在的字段和记录，用来判断有没有被人改过 */
  async baseContent(app: string, table: string): Promise<unknown> {
    const [fields, records] = [
      await this.fields(app, table) as { field_name?: string; type?: number }[],
      await this.all<{ record_id: string; fields?: Record<string, unknown> }>((page_token) => this.http.json('POST', this.table(app, table, 'records/search'), { page_size: 500, page_token }, {})),
    ]
    return [fields.map((f) => [f.field_name, f.type]), records.map((r) => [r.record_id, Object.entries(r.fields ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))])]
  }

  async deleteRecords(app: string, table: string, records: string[]) {
    for (let i = 0; i < records.length; i += 500) {
      await this.http.json('POST', this.table(app, table, 'records/batch_delete'), {}, { records: records.slice(i, i + 500) })
    }
  }

  async createRecords(app: string, table: string, records: { fields: Record<string, unknown> }[]) {
    for (let i = 0; i < records.length; i += 500) {
      await this.http.json('POST', this.table(app, table, 'records/batch_create'), { client_token: randomUUID() }, { records: records.slice(i, i + 500) })
    }
  }
}

const edit = () => ({ document_revision_id: -1, client_token: randomUUID() })

function multipart(fields: Record<string, string | number>, data: Uint8Array, name: string): FormData {
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.set(key, String(value))
  form.set('file', new Blob([data as Uint8Array<ArrayBuffer>]), name)
  return form
}
