import { colorFlowchart } from '../format/diagram.ts'
import { type Palette, paintSvg, paletteOf } from '../format/palettes.ts'
import { walk } from '../format/text.ts'
import { MAX_REQUEST_BLOCKS, MAX_REQUEST_BOARDS, MAX_REQUEST_IMAGES } from '../format/parse.ts'
import type { BaseData, Block, CloudDoc, Diagram, Local, FieldValue, SheetData, TextBody, TextElement, TextStyle } from '../format/types.ts'
import { TEXT_KEYS, Type } from '../format/types.ts'
import type { FeishuApi, FieldSpec, RemoteBlock } from './api.ts'
import { AuthExpiredError, FeishuError } from './http.ts'
import { firstSnapshot, type Snapshot } from './sync.ts'

export interface Media {
  name: string
  data: Uint8Array
  /** 图片的像素尺寸 */
  width?: number
  height?: number
  /** 没有指定宽度时的显示宽度。SVG 按两倍尺寸输出，显示宽度是像素的一半 */
  shown?: number
}

export interface PublishInput {
  doc: CloudDoc
  api: FeishuApi
  openId: string
  /** 本地文件的内容摘要，内容变了摘要就会变 */
  fileKey: (ref: string) => string
  /** 读取图片或附件的内容。图片会转成飞书文档支持的格式，附件保持原样 */
  media: (local: Local, kind: 'image' | 'file') => Promise<Media>
  /** 要更新的飞书文档；不传则新建 */
  target?: string
  folder?: string
  /** 新文档一建好就回调，之后即使失败也能找到它 */
  onCreated: (docId: string) => void
  onProgress: (stage: string, percent: number) => void
}

export interface PublishResult {
  docId: string
  url: string
  revision: number
  /** 没能写进飞书文档的内容 */
  notes: string[]
  /** 写完时两边的样子，下次更新时据此只改有变化的部分 */
  snapshot: Snapshot | undefined
}

/** 单次创建嵌套块的资源上限（开放平台错误码 1770035 的说明，其中没有写画板） */
const LIMITS: Record<string, number> = {
  blocks: MAX_REQUEST_BLOCKS, image: MAX_REQUEST_IMAGES, board: MAX_REQUEST_BOARDS, file: 200, sheet: 5, base: 5, chat: 200, user: 200, doc: 200,
}
const COUNTED: Record<number, string> = {
  [Type.Image]: 'image', [Type.Board]: 'board', [Type.File]: 'file', [Type.Sheet]: 'sheet', [Type.Bitable]: 'base', [Type.ChatCard]: 'chat',
}
/** 电子表格创建时最多 9 行 9 列，之后再扩展 */
const SHEET_START = 9
/** 宽版文档的正文宽度，图片显示得更宽没有意义 */
const MAX_IMAGE_WIDTH = 1020

/** 只用开放接口把块结构写成飞书文档，过程中没有任何模型参与 */
export async function publish(input: PublishInput): Promise<PublishResult> {
  const { doc, api, onProgress } = input
  onProgress('创建文档', 3)
  const docId = input.target ?? (await api.createDocument(doc.title, input.folder))
  if (!input.target) input.onCreated(docId)
  const writer = new Writer(input, docId)
  // 更新时先把新内容写在末尾，全部成功后再删掉旧内容，中途失败不会丢东西
  const old = input.target ? await writer.childCount() : 0
  try {
    await writer.insert(docId, doc.roots)
    await writer.fill()
    if (input.target) {
      onProgress('替换旧内容', 95)
      await api.deleteChildren(docId, docId, 0, old)
      await api.setTitle(docId, doc.title)
    }
  } catch (err) {
    if (input.target) await writer.childCount().then((now) => api.deleteChildren(docId, docId, old, now)).catch(() => {})
    throw err
  }
  await writer.cover()
  const url = await writer.url()
  await writer.linkHeadings(url)
  const snapshot = await firstSnapshot(input, writer)
  return { docId, url, revision: (await api.document(docId)).revision, notes: writer.notes, snapshot }
}

export class Writer {
  readonly notes: string[] = []
  readonly input: PublishInput
  readonly docId: string
  readonly blocks: Map<string, Block>
  private readonly palette: Palette
  /** 解析时的临时 ID → 飞书文档里的实际 ID */
  readonly ids = new Map<string, string>()
  /** 这次新写入的块 */
  readonly fresh = new Set<string>()
  /** 没能写入内容的块，下次更新时重试 */
  readonly failed = new Set<string>()
  /** 飞书找不到的文档，引用它的地方写成普通链接 */
  private readonly unknown = new Set<string>()

  constructor(input: PublishInput, docId: string) {
    this.input = input
    this.docId = docId
    this.blocks = input.doc.blocks
    this.palette = paletteOf(input.doc.palette)
  }

  async childCount(): Promise<number> {
    const all = await this.input.api.blocks(this.docId)
    return all.find((b) => b.block_id === this.docId)?.children?.length ?? 0
  }

  async url(): Promise<string> {
    const url = await this.input.api.documentUrl(this.docId).catch(rethrowAuth)
    return url ?? `https://www.feishu.cn/docx/${this.docId}`
  }

  // ───────────────────────── 写入块 ─────────────────────────

  /** 按接口上限把子块分成若干批，依次放到父块的 index 处，-1 表示末尾 */
  async insert(parent: string, children: string[], index = -1) {
    const send = async (roots: string[], childrenOf: (b: Block) => string[]) => {
      await this.send(parent, roots, childrenOf, index)
      if (index >= 0) index += roots.length
    }
    let batch: string[] = []
    let used: Record<string, number> = {}
    const flush = async () => {
      if (batch.length) await send(batch, (b) => b.children)
      batch = []
      used = {}
    }
    for (const id of children) {
      const cost = this.cost(id)
      if (exceeds(add(used, cost))) await flush()
      if (!exceeds(cost)) {
        batch.push(id)
        used = add(used, cost)
        continue
      }
      // 自身就超过一批的列表、引用等：先建外层，再分批补子块。引用和高亮块不能是空的，带上第一个子块
      const block = this.blocks.get(id)!
      const keep = block.text ? 0 : 1
      await send([id], (b) => (b.block_id === id ? b.children.slice(0, keep) : b.children))
      await this.insert(this.ids.get(id)!, block.children.slice(keep))
    }
    await flush()
  }

  private async send(parent: string, roots: string[], childrenOf: (b: Block) => string[], index: number) {
    const ids = await this.citing([...walk(this.blocks, roots)], () => {
      const descendants: object[] = []
      const visit = (id: string) => {
        const block = this.blocks.get(id)!
        const children = childrenOf(block)
        descendants.push({ block_id: id, block_type: block.block_type, children: children.map((c) => this.slot(c)), ...this.wire(block) })
        if (block.file) descendants.push({ block_id: this.slot(id), block_type: Type.View, view: { view_type: block.file.view_type }, children: [id] })
        children.forEach(visit)
      }
      roots.forEach(visit)
      return this.input.api.createDescendants(this.docId, parent, roots.map((id) => this.slot(id)), descendants, index)
    })
    for (const [temporary, real] of ids) {
      this.ids.set(temporary, real)
      if (this.blocks.has(temporary)) this.fresh.add(temporary)
    }
    this.input.onProgress('写入正文', 5 + Math.min(45, Math.round((this.ids.size / this.blocks.size) * 45)))
  }

  /** 有一处引用的飞书文档找不到，飞书就会拒绝整个请求。这时把找不到的改成普通链接，再写一次 */
  async citing<T>(blocks: Block[], write: () => Promise<T>): Promise<T> {
    try {
      return await write()
    } catch (err) {
      if (!(err instanceof FeishuError && err.citationMissing)) throw err
      const cited = new Map<string, { token: string; obj_type: number; title: string; line: number }>()
      for (const { text, local } of blocks) {
        for (const { mention_doc: d } of text?.elements ?? []) if (d && !this.unknown.has(d.token) && !cited.has(d.token)) cited.set(d.token, { ...d, line: local.line })
      }
      if (!cited.size) throw err
      const docs = [...cited.values()]
      const missing = await this.input.api.missingDocuments(docs).catch((e) => rethrowAuth(e) ?? new Set<string>())
      const bad = docs.filter((d) => missing.has(d.token))
      // 查不出是哪一个时，这批全部改成链接
      for (const d of bad.length ? bad : docs) {
        this.unknown.add(d.token)
        this.notes.push(`第 ${d.line} 行引用的文档「${d.title}」飞书识别不了，已改成普通链接`)
      }
      return this.citing(blocks, write)
    }
  }

  /** 附件不能直接放进文档，外面必须有一层视图块。返回放进父块的那个 ID */
  slot = (id: string) => (this.blocks.get(id)!.file ? `${id}-view` : id)

  private cost(id: string): Record<string, number> {
    const out: Record<string, number> = {}
    const count = (key: string) => (out[key] = (out[key] ?? 0) + 1)
    for (const b of walk(this.blocks, [id])) {
      count('blocks')
      if (b.file) count('blocks') // 视图块
      if (COUNTED[b.block_type]) count(COUNTED[b.block_type]!)
      for (const e of b.text?.elements ?? []) {
        if (e.mention_user) count('user')
        if (e.mention_doc) count('doc')
      }
    }
    return out
  }

  /** 块内容 → 接口参数 */
  private wire(b: Block): object {
    if (b.text) return { [TEXT_KEYS[b.block_type]!]: { style: b.text.style ?? {}, elements: this.elements(b.text) } }
    switch (b.block_type) {
      case Type.Divider: return { divider: {} }
      case Type.QuoteContainer: return { quote_container: {} }
      case Type.TableCell: return { table_cell: {} }
      case Type.Callout: return { callout: b.callout }
      case Type.Grid: return { grid: b.grid }
      case Type.GridColumn: return { grid_column: b.grid_column }
      case Type.Table: return { table: b.table }
      case Type.ChatCard: return { chat_card: b.chat_card }
      case Type.Iframe: return { iframe: { component: { ...b.iframe!.component, url: encodeURIComponent(b.iframe!.component.url) } } }
      case Type.Image: return { image: { align: b.image!.align } }
      case Type.File: return { file: { token: '' } }
      case Type.Board: return { board: { align: 2 } }
      case Type.Bitable: return { bitable: { view_type: 1 } }
      case Type.Sheet: {
        const { rows } = b.local.sheet!
        return { sheet: { row_size: Math.min(rows.length, SHEET_START), column_size: Math.min(rows[0]!.length, SHEET_START) } }
      }
    }
    throw new Error(`没有处理的块类型：${b.block_type}`)
  }

  /** headingUrl 为空时，文内链接先写成普通文字，等标题有了实际地址再补 */
  elements(body: TextBody, headingUrl?: (anchor: string) => string | undefined): TextElement[] {
    if (!body.elements.length) return [{ text_run: { content: '' } }]
    const styled = (style: TextStyle | undefined) => {
      if (!style?.link) return style ? { text_element_style: style } : {}
      const { link, ...rest } = style
      const url = link.url.startsWith('#') ? headingUrl?.(link.url.slice(1)) : link.url
      return { text_element_style: url ? { ...rest, link: { url: encodeURIComponent(url) } } : rest }
    }
    return body.elements.map((e): TextElement => {
      if (e.text_run) return { text_run: { content: e.text_run.content, ...styled(e.text_run.text_element_style) } }
      if (e.equation) return e
      if (e.mention_user) return { mention_user: { user_id: e.mention_user.user_id, ...styled(e.mention_user.text_element_style) } as never }
      if (e.mention_doc) {
        const { token, obj_type, url, title } = e.mention_doc
        if (this.unknown.has(token)) return { text_run: { content: title, ...styled({ ...e.mention_doc.text_element_style, link: { url } }) } }
        return { mention_doc: { token, obj_type, url: encodeURIComponent(url), ...styled(e.mention_doc.text_element_style) } as never }
      }
      const { expire_time, is_whole_day } = e.reminder!
      return {
        reminder: {
          create_user_id: this.input.openId, is_notify: false, is_whole_day,
          expire_time: String(expire_time), notify_time: String(expire_time), ...styled(e.reminder!.text_element_style),
        } as never,
      }
    })
  }

  // ───────────────────────── 补充内容 ─────────────────────────

  /** 图片、附件、画板和表格数据只能在块建好之后写入 */
  async fill() {
    const jobs = [...this.fresh].flatMap((id) => {
      const block = this.blocks.get(id)!
      return FILLED.has(block.block_type) ? [{ block, real: this.ids.get(id)! }] : []
    })
    if (jobs.length) {
      const remote = new Map((await this.input.api.blocks(this.docId)).map((b) => [b.block_id, b]))
      for (const [i, { block, real }] of jobs.entries()) {
        const name = FILLED.get(block.block_type)!
        this.input.onProgress(`写入${name} ${i + 1}/${jobs.length}`, 50 + Math.round((i / jobs.length) * 40))
        try {
          await this.fillOne(block, remote.get(real) ?? { block_id: real, block_type: block.block_type }, remote)
        } catch (err) {
          rethrowAuth(err)
          this.failed.add(block.block_id)
          this.notes.push(`第 ${block.local.line} 行的${name}没有写入：${(err as Error).message}`)
        }
      }
    }
    await this.mergeCells()
  }

  private async fillOne(block: Block, target: RemoteBlock, remote: Map<string, RemoteBlock>) {
    const { api } = this.input
    switch (block.block_type) {
      case Type.Image: {
        await this.setImage(target.block_id, block.local, block.image!)
        return
      }
      case Type.File: {
        const media = await this.input.media(block.local, 'file')
        const token = await api.uploadMedia('docx_file', this.docId, target.block_id, block.file!.name, media.data)
        await api.updateBlocks(this.docId, [{ block_id: target.block_id, replace_file: { token } } as never])
        return
      }
      case Type.Board: {
        const diagram = block.local.diagram!
        try {
          await this.draw(target.board!.token!, diagram)
        } catch (err) {
          rethrowAuth(err)
          this.ids.set(block.block_id, (await this.replaceBoard(target, diagram, remote)) ?? target.block_id)
          const instead = diagram.syntax === 'svg' ? '已改为图片' : '已用代码块保留源码'
          this.notes.push(`第 ${block.local.line} 行的图没有画成，${instead}：${(err as Error).message}`)
        }
        return
      }
      case Type.Sheet:
        return fillSheet(api, splitToken(target.sheet!.token!), block.local.sheet!)
      case Type.Bitable:
        return fillBase(api, splitToken(target.bitable!.token!), block.local.base!)
    }
  }

  /** 飞书把图片的原始尺寸和缩放比例分开记录，直接写显示尺寸会丢掉原始尺寸 */
  async setImage(id: string, local: Local, image: NonNullable<Block['image']>) {
    const media = await this.input.media(local.svg ? { ...local, svg: paintSvg(local.svg, this.palette) } : local, 'image')
    const token = await this.input.api.uploadMedia('docx_image', this.docId, id, media.name, media.data)
    const { width, height } = media
    const scale = width ? Math.min(local.width ?? media.shown ?? width, MAX_IMAGE_WIDTH) / width : 1
    const size = width && height ? { width, height, ...(scale === 1 ? {} : { scale: Math.floor(scale * 1e6) / 1e6 }) } : {}
    await this.input.api.updateBlocks(this.docId, [{ block_id: id, replace_image: { token, ...image, ...size } } as never])
  }

  /** 先用带配色的版本；万一飞书不接受，再用作者的原文 */
  private async draw(board: string, { syntax, code }: Diagram) {
    const { api } = this.input
    const colored = syntax === 'svg' ? paintSvg(code, this.palette) : syntax === 'mermaid' ? colorFlowchart(code, this.palette) : code
    try {
      await api.drawDiagram(board, { syntax, code: colored })
    } catch (err) {
      rethrowAuth(err)
      if (colored === code || syntax === 'svg') throw err
      await api.drawDiagram(board, { syntax, code })
    }
  }

  /** 飞书画不出来的图：SVG 换成图片，其他换成写着源码的代码块 */
  private async replaceBoard(target: RemoteBlock, { syntax, code }: Diagram, remote: Map<string, RemoteBlock>): Promise<string | undefined> {
    // 之前的替换不改变同级块的数量，读到的位置一直有效
    const index = (remote.get(target.parent_id ?? '')?.children ?? []).indexOf(target.block_id)
    if (index < 0) return undefined
    const { api } = this.input
    let id: string
    if (syntax === 'svg') {
      id = await api.createBlock(this.docId, target.parent_id!, index, { block_type: Type.Image, image: {} })
      await this.setImage(id, { line: 0, svg: code }, { align: 2 })
    } else {
      id = await api.createBlock(this.docId, target.parent_id!, index, { block_type: Type.Code, code: { style: { language: 1 }, elements: [{ text_run: { content: code } }] } })
    }
    await api.deleteChildren(this.docId, target.parent_id!, index + 1, index + 2)
    return id
  }

  async cover() {
    const { api, doc, target } = this.input
    try {
      if (doc.cover) {
        const media = await this.input.media({ line: 0, src: doc.cover }, 'image')
        await api.setCover(this.docId, await api.uploadMedia('docx_image', this.docId, this.docId, media.name, media.data))
      } else if (target && (await api.document(this.docId)).hasCover) await api.setCover(this.docId, null)
    } catch (err) {
      rethrowAuth(err)
      this.notes.push(`封面没有写入：${(err as Error).message}`)
    }
  }

  /** 每个请求里同一个表格只能出现一次，所以每轮给每个表格合并一处 */
  private async mergeCells() {
    const tables = [...this.fresh].flatMap((id) => {
      const merges = this.blocks.get(id)!.local.merges ?? []
      return merges.length ? [{ real: this.ids.get(id)!, merges }] : []
    })
    for (let i = 0; tables.some((t) => t.merges[i]); i++) {
      const requests = tables.filter((t) => t.merges[i]).map(({ real, merges }) => {
        const m = merges[i]!
        return {
          block_id: real,
          merge_table_cells: { row_start_index: m.row, row_end_index: m.row + m.rows, column_start_index: m.col, column_end_index: m.col + m.cols },
        }
      })
      await this.input.api.updateBlocks(this.docId, requests)
    }
  }

  /** 标题写的 id → 飞书文档里对应的块 */
  headingId(anchor: string): string | undefined {
    this.anchors ??= new Map([...this.blocks.values()].flatMap((b) => (b.local.anchor ? [[b.local.anchor, b.block_id] as const] : [])))
    return this.ids.get(this.anchors.get(anchor) ?? '')
  }
  private anchors: Map<string, string> | undefined

  headingUrl = (url: string) => (anchor: string) => {
    const real = this.headingId(anchor)
    return real && `${url}#${real}`
  }

  /** 文内链接指向标题的实际地址，要等文档写完才知道 */
  async linkHeadings(url: string) {
    const requests = [...this.fresh].flatMap((id) => {
      const body = this.blocks.get(id)!.text
      return body && anchorsOf(body).length ? [{ block_id: this.ids.get(id)!, update_text_elements: { elements: this.elements(body, this.headingUrl(url)) } }] : []
    })
    try {
      await this.input.api.updateBlocks(this.docId, requests)
    } catch (err) {
      rethrowAuth(err)
      this.notes.push(`文内跳转链接没有写入：${(err as Error).message}`)
    }
  }
}

/** 文内链接指向的标题 */
export const anchorsOf = (body: TextBody): string[] =>
  body.elements.flatMap((e) => (e.text_run?.text_element_style?.link?.url.startsWith('#') ? [e.text_run.text_element_style.link.url.slice(1)] : []))

const FILLED = new Map<number, string>([
  [Type.Image, '图片'], [Type.File, '附件'], [Type.Board, '画板'], [Type.Sheet, '电子表格'], [Type.Bitable, '多维表格'],
])

export function rethrowAuth(err: unknown): undefined {
  if (err instanceof AuthExpiredError) throw err
  return undefined
}

const add = (a: Record<string, number>, b: Record<string, number>) => {
  const out = { ...a }
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v
  return out
}
const exceeds = (cost: Record<string, number>) => Object.entries(cost).some(([k, v]) => v > LIMITS[k]!)

/** 内嵌资源的 token 形如「文档 token_子表 ID」 */
export function splitToken(token: string): [string, string] {
  const at = token.lastIndexOf('_')
  return [token.slice(0, at), token.slice(at + 1)]
}

// ───────────────────────── 电子表格 ─────────────────────────

export function columnName(index: number): string {
  let out = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out
  return out
}

const visualLength = (text: string) => [...text].reduce((n, c) => n + (c.codePointAt(0)! > 0xff ? 2 : 1), 0)

async function fillSheet(api: FeishuApi, [book, sheet]: [string, string], data: SheetData) {
  const rows = data.rows.length
  const cols = data.rows[0]!.length
  const range = (r1: number, c1: number, r2: number, c2: number) => `${sheet}!${columnName(c1)}${r1 + 1}:${columnName(c2)}${r2 + 1}`
  await api.addSheetSize(book, sheet, 'ROWS', rows - SHEET_START)
  await api.addSheetSize(book, sheet, 'COLUMNS', cols - SHEET_START)
  await api.writeSheet(book, range(0, 0, rows - 1, cols - 1), data.rows.map((row) => row.map((c) => c.value)))
  for (const m of data.merges) await api.mergeSheet(book, range(m.row, m.col, m.row + m.rows - 1, m.col + m.cols - 1))

  const styles: { ranges: string[]; style: object }[] = []
  if (data.headerRows) styles.push({ ranges: [range(0, 0, data.headerRows - 1, cols - 1)], style: { font: { bold: true }, backColor: '#F5F6F7' } })
  for (const align of [0, 1, 2]) {
    const ranges = data.rows.flatMap((row, r) => row.flatMap((c, i) => (c.align === align ? [range(r, i, r, i)] : [])))
    if (ranges.length) styles.push({ ranges, style: { hAlign: align } })
  }
  await api.styleSheet(book, styles)
  if (data.headerRows && data.headerRows < rows) await api.freezeRows(book, sheet, data.headerRows)
  for (let c = 0; c < cols; c++) {
    const longest = Math.max(...data.rows.map((row) => visualLength(row[c]!.text)))
    await api.setColumnWidth(book, sheet, c + 1, data.widths[c] ?? Math.min(360, Math.max(80, longest * 8 + 24)))
  }
}

// ───────────────────────── 多维表格 ─────────────────────────

export function fieldSpec(field: BaseData['fields'][number], values: FieldValue[]): FieldSpec {
  const field_name = field.name
  const numbers = values.filter((v) => typeof v === 'number')
  const decimals = Math.min(4, Math.max(0, ...numbers.map((n) => String(n).split('.')[1]?.length ?? 0)))
  switch (field.kind) {
    case 'number': {
      const grouped = numbers.some((n) => Math.abs(n) >= 1000)
      return { field_name, type: 2, property: { formatter: grouped ? (decimals ? '1,000.00' : '1,000') : decimals ? `0.${'0'.repeat(decimals)}` : '0' } }
    }
    case 'select':
    case 'multi-select': {
      const names = [...new Set(values.flat().filter((v) => typeof v === 'string'))]
      return { field_name, type: field.kind === 'select' ? 3 : 4, property: { options: names.map((name) => ({ name })) } }
    }
    case 'date': return { field_name, type: 5, property: { date_formatter: numbers.some((ms) => ms % 3_600_000 || new Date(ms + 8 * 3_600_000).getUTCHours()) ? 'yyyy/MM/dd HH:mm' : 'yyyy/MM/dd' } }
    case 'checkbox': return { field_name, type: 7 }
    case 'url': return { field_name, type: 15 }
    case 'phone': return { field_name, type: 13 }
    case 'email': return { field_name, type: 1, ui_type: 'Email' }
    case 'progress': return { field_name, type: 2, ui_type: 'Progress', property: { formatter: '0%' } }
    case 'currency': return { field_name, type: 2, ui_type: 'Currency', property: { formatter: decimals ? '0.00' : '0', currency_code: field.currency ?? 'CNY' } }
    case 'rating': return { field_name, type: 2, ui_type: 'Rating', property: { formatter: '0', min: 1, max: 5, rating: { symbol: 'star' } } }
    default: return { field_name, type: 1 }
  }
}

/** 新建的多维表格自带几个默认字段和空记录，先改造第一列，再替换其余的 */
async function fillBase(api: FeishuApi, [app, table]: [string, string], data: BaseData) {
  const specs = data.fields.map((f, c) => fieldSpec(f, data.records.map((r) => r[c]!)))
  const existing = await api.fields(app, table)
  const primary = existing.find((f) => f.is_primary) ?? existing[0]!
  for (const f of existing) if (f !== primary) await api.deleteField(app, table, f.field_id)
  await api.updateField(app, table, primary.field_id, specs[0]!)
  for (const spec of specs.slice(1)) await api.createField(app, table, spec)
  await api.deleteRecords(app, table, await api.recordIds(app, table))
  const records = data.records.map((row) => ({
    fields: Object.fromEntries(
      row.flatMap((v, c) => {
        const { name, kind } = data.fields[c]!
        if (v === null) return []
        return [[name, kind === 'phone' ? String(v).replace(/(?!^\+)\D/g, '') : v]]
      }),
    ),
  }))
  await api.createRecords(app, table, records)
}

/** 这篇文档需要用到的权限名称，与 feishu/app.ts 的 CAPABILITIES 对应 */
export function requiredCapabilities(doc: CloudDoc): string[] {
  const used = new Set(['创建和编辑飞书文档'])
  if (doc.cover) used.add('上传图片和附件')
  for (const b of doc.blocks.values()) {
    if (b.block_type === Type.Image || b.block_type === Type.File) used.add('上传图片和附件')
    if (b.block_type === Type.Board) used.add('画板')
    if (b.block_type === Type.Sheet) used.add('电子表格')
    if (b.block_type === Type.Bitable) used.add('多维表格')
  }
  return [...used]
}

