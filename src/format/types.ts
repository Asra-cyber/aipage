/** 飞书文档的块结构，与开放平台「块的数据结构」一致。网页预览和转成飞书文档都以它为准 */

export const Type = {
  Page: 1, Text: 2, Heading1: 3, Heading9: 11, Bullet: 12, Ordered: 13, Code: 14, Todo: 17, Bitable: 18, Callout: 19,
  ChatCard: 20, Divider: 22, File: 23, Grid: 24, GridColumn: 25, Iframe: 26, Image: 27, Sheet: 30, Table: 31,
  TableCell: 32, View: 33, QuoteContainer: 34, Board: 43,
} as const

export interface TextStyle {
  bold?: boolean
  italic?: boolean
  strikethrough?: boolean
  underline?: boolean
  inline_code?: boolean
  text_color?: number
  background_color?: number
  /** url 保存原始地址，提交给飞书时再编码；#id 指向文内标题 */
  link?: { url: string }
  /** 数字的来源。只在编辑时使用，显示和提交时已经换成 [1] 这样的标记 */
  source?: string
}

interface Styled {
  text_element_style?: TextStyle
}

export interface TextElement {
  text_run?: Styled & { content: string }
  /** name、title 只用于网页显示，不提交给飞书 */
  mention_user?: Styled & { user_id: string; name: string }
  mention_doc?: Styled & { token: string; obj_type: number; url: string; title: string }
  reminder?: Styled & { expire_time: number; is_whole_day: boolean }
  equation?: Styled & { content: string }
}

export interface BodyStyle {
  align?: number
  done?: boolean
  folded?: boolean
  language?: number
  wrap?: boolean
  background_color?: string
  indentation_level?: string
  sequence?: string
}

export interface TextBody {
  elements: TextElement[]
  style?: BodyStyle
}

export interface Merge {
  row: number
  col: number
  rows: number
  cols: number
}

export interface SheetCell {
  text: string
  value: string | number | { type: 'formula' | 'url'; text: string; link?: string }
  align?: number
}

export interface SheetData {
  rows: SheetCell[][]
  headerRows: number
  merges: Merge[]
  widths: number[]
}

export type FieldKind = 'text' | 'number' | 'select' | 'multi-select' | 'date' | 'checkbox' | 'url' | 'phone' | 'email' | 'progress' | 'currency' | 'rating'

export type FieldValue = string | number | boolean | string[] | { text: string; link: string } | null

export interface BaseData {
  fields: { name: string; kind: FieldKind; currency?: string }[]
  records: FieldValue[][]
}

export interface Diagram {
  syntax: 'mermaid' | 'plantuml' | 'svg'
  code: string
}

/** 接口之外的信息：本地文件地址、表格数据等，提交前会去掉 */
export interface Local {
  line: number
  /** 图片、附件在源码里写的地址 */
  src?: string
  /** 作者给标题写的 id，供文内链接使用 */
  anchor?: string
  /** 标题要自动编号，或从指定的数字开始 */
  seq?: string
  svg?: string
  /** 图画了什么，供读屏软件使用 */
  alt?: string
  /** 图表和表格引用的数据文件 */
  data?: string
  /** 编辑时作为一个整体的内容：原来的源码，以及跟它一起显示的其他块 */
  raw?: { html: string; rest: string[] }
  width?: number
  diagram?: Diagram
  sheet?: SheetData
  base?: BaseData
  merges?: Merge[]
}

export interface Block {
  block_id: string
  block_type: number
  children: string[]
  local: Local
  text?: TextBody
  callout?: { background_color?: number; border_color?: number; text_color?: number; emoji_id?: string }
  chat_card?: { chat_id: string }
  file?: { name: string; view_type: number }
  grid?: { column_size: number }
  grid_column?: { width_ratio: number }
  iframe?: { component: { type: number; url: string } }
  image?: { align: number; caption?: { content: string } }
  table?: { property: { row_size: number; column_size: number; column_width: number[]; header_row: boolean; header_column: boolean } }
}

/** 文本类块的内容在接口里按类型放在不同字段下，内部统一用 text */
export const TEXT_KEYS: Record<number, string> = {
  2: 'text', 3: 'heading1', 4: 'heading2', 5: 'heading3', 6: 'heading4', 7: 'heading5', 8: 'heading6', 9: 'heading7',
  10: 'heading8', 11: 'heading9', 12: 'bullet', 13: 'ordered', 14: 'code', 17: 'todo',
}

export interface Problem {
  /** error：内容会丢失或无法转成飞书文档，必须修改；warning：已自动处理，不影响使用 */
  level: 'error' | 'warning'
  message: string
  hint?: string
  lines: number[]
}

export interface TocItem {
  id: string
  level: number
  text: string
}

export interface CloudDoc {
  title: string
  /** 标题在源码里的行号 */
  titleLine: number
  /** 封面图片的地址，没有时为空 */
  cover: string
  palette: string
  roots: string[]
  blocks: Map<string, Block>
  problems: Problem[]
}
