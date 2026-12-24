import { DatabaseSync } from 'node:sqlite'
import type { Snapshot } from './feishu/snapshot.ts'
import type { Mode } from './format/source.ts'

export interface User {
  open_id: string
  /** 用户在同一企业的所有应用里相同的标识，文档归属以它为准 */
  union_id: string
  name: string
  avatar_url: string
  access_token: string
  access_expires_at: number
  refresh_token: string
  refresh_expires_at: number
}

export type CloudState = '' | 'publishing' | 'ready' | 'failed'

export interface Doc {
  id: string
  owner: string
  /** 命令行提交时的来源文件标识，再次提交同一个文件会更新原来的文档 */
  source_key: string
  title: string
  mode: Mode
  /** 自由排版的风格，或飞书文档模式的配色 */
  style: string
  html: string
  excerpt: string
  word_count: number
  created_at: number
  updated_at: number
  cloud_id: string
  cloud_url: string
  /** 写完那一刻的飞书文档版本；之后有人在飞书里改过，版本号会变大 */
  cloud_revision: number
  /** 飞书文档对应的内容版本，即当时的 updated_at */
  cloud_source_at: number
  cloud_state: CloudState
  cloud_stage: string
  cloud_progress: number
  cloud_error: string
  cloud_notes: string[]
}

/** 切换写作方式之前的那一版，用来原样切回去 */
export interface Version {
  html: string
  updated_at: number
  /** 当前内容的 updated_at 仍是这个值，说明切换之后没有改过 */
  matches: number
}

/** draft：还没交给 AI；open：等 AI 处理；done：AI 已回复，等用户确认；closed：用户已关闭；ignored：从飞书取回后用户不要的 */
export type CommentState = 'draft' | 'open' | 'done' | 'closed' | 'ignored'

export interface Note {
  author: 'user' | 'ai'
  text: string
  at: number
  /** 来自飞书文档里的评论 */
  from?: 'feishu'
}

export interface Comment {
  id: string
  doc_id: string
  /** 对全文、一段文字，还是一整块（图、表格）提的意见 */
  kind: 'page' | 'text' | 'block'
  /** 圈中的原文 */
  quote: string
  label: string
  /** 对应源码的第几段到第几段。对全文提的、原文已删掉的是 -1 */
  first: number
  last: number
  state: CommentState
  /** 交给 AI 那一刻的内容，用来显示改了什么 */
  before: { text: string; source: string } | null
  notes: Note[]
  /** 从飞书取回的：那条评论的 ID，以及已经取回几条回复 */
  origin: { id: string; replies: number } | null
  created_at: number
  updated_at: number
}

export interface Asset {
  /** 源码里写的地址，如 ./images/a.png */
  ref: string
  file: string
  size: number
  width: number
  height: number
}

export interface Settings {
  mode: Mode
  /** 自由排版的风格，空表示让 AI 选 */
  style: string
  /** 飞书文档模式的配色，空表示让 AI 选 */
  palette: string
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  open_id TEXT PRIMARY KEY,
  union_id TEXT NOT NULL,
  name TEXT NOT NULL,
  avatar_url TEXT NOT NULL,
  access_token TEXT NOT NULL,
  access_expires_at INTEGER NOT NULL,
  refresh_token TEXT NOT NULL,
  refresh_expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  open_id TEXT NOT NULL REFERENCES users(open_id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS settings (
  owner TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  style TEXT NOT NULL,
  palette TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE TABLE IF NOT EXISTS visitors (
  owner TEXT PRIMARY KEY
) STRICT;
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  source_key TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  mode TEXT NOT NULL,
  style TEXT NOT NULL DEFAULT '',
  html TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  word_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  cloud_id TEXT NOT NULL DEFAULT '',
  cloud_url TEXT NOT NULL DEFAULT '',
  cloud_revision INTEGER NOT NULL DEFAULT 0,
  cloud_source_at INTEGER NOT NULL DEFAULT 0,
  cloud_state TEXT NOT NULL DEFAULT '',
  cloud_stage TEXT NOT NULL DEFAULT '',
  cloud_progress INTEGER NOT NULL DEFAULT 0,
  cloud_error TEXT NOT NULL DEFAULT '',
  cloud_notes TEXT NOT NULL DEFAULT '[]'
) STRICT;
CREATE INDEX IF NOT EXISTS documents_by_owner ON documents (owner, updated_at DESC);
CREATE TABLE IF NOT EXISTS versions (
  doc_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  html TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  matches INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS clouds (
  doc_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  cloud_id TEXT NOT NULL,
  snapshot TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  quote TEXT NOT NULL,
  label TEXT NOT NULL,
  first INTEGER NOT NULL,
  last INTEGER NOT NULL,
  state TEXT NOT NULL,
  before TEXT NOT NULL,
  notes TEXT NOT NULL,
  origin TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS comments_by_doc ON comments (doc_id, created_at);
CREATE TABLE IF NOT EXISTS assets (
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  ref TEXT NOT NULL,
  file TEXT NOT NULL,
  size INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  PRIMARY KEY (doc_id, ref)
) STRICT;
`

export type DocPatch = Partial<Omit<Doc, 'id' | 'owner' | 'created_at'>>

export class Store {
  readonly db: DatabaseSync

  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;')
    this.db.exec(SCHEMA)
    const columns = this.db.prepare('PRAGMA table_info(settings)').all() as { name: string }[]
    if (!columns.some((c) => c.name === 'palette')) this.db.exec(`ALTER TABLE settings ADD COLUMN palette TEXT NOT NULL DEFAULT ''`)
  }

  // ── 用户 ──

  saveUser(u: User) {
    this.db
      .prepare(
        `INSERT INTO users (open_id, union_id, name, avatar_url, access_token, access_expires_at, refresh_token, refresh_expires_at)
         VALUES (:open_id, :union_id, :name, :avatar_url, :access_token, :access_expires_at, :refresh_token, :refresh_expires_at)
         ON CONFLICT (open_id) DO UPDATE SET union_id = excluded.union_id, name = excluded.name, avatar_url = excluded.avatar_url,
           access_token = excluded.access_token, access_expires_at = excluded.access_expires_at,
           refresh_token = excluded.refresh_token, refresh_expires_at = excluded.refresh_expires_at`,
      )
      .run({ ...u })
  }

  user(openId: string): User | undefined {
    return this.db.prepare('SELECT * FROM users WHERE open_id = ?').get(openId) as User | undefined
  }

  /** 本机模式只保留一个飞书账号 */
  onlyUser(): User | undefined {
    return this.db.prepare('SELECT * FROM users LIMIT 1').get() as User | undefined
  }

  deleteUsers(except = '') {
    this.db.prepare('DELETE FROM users WHERE open_id <> ?').run(except)
  }

  createSession(id: string, openId: string, expiresAt: number) {
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now())
    this.db.prepare('INSERT INTO sessions (id, open_id, expires_at) VALUES (?, ?, ?)').run(id, openId, expiresAt)
  }

  sessionUser(id: string): User | undefined {
    return this.db
      .prepare('SELECT u.* FROM sessions s JOIN users u ON u.open_id = s.open_id WHERE s.id = ? AND s.expires_at > ?')
      .get(id, Date.now()) as User | undefined
  }

  deleteSession(id: string) {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
  }

  /** 记下来过的用户，只有第一次返回 true */
  firstVisit(owner: string): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO visitors (owner) VALUES (?)').run(owner).changes > 0
  }

  settings(owner: string): Settings {
    const row = this.db.prepare('SELECT mode, style, palette FROM settings WHERE owner = ?').get(owner) as Settings | undefined
    return row ? { ...row } : { mode: 'feishu', style: '', palette: '' }
  }

  saveSettings(owner: string, { mode, style, palette }: Settings) {
    this.db.prepare('INSERT OR REPLACE INTO settings (owner, mode, style, palette) VALUES (?, ?, ?, ?)').run(owner, mode, style, palette)
  }

  // ── 文档。所有读取都带 owner 条件：用户只能看到自己的 ──

  insertDoc(d: Pick<Doc, 'id' | 'owner' | 'source_key' | 'title' | 'mode' | 'style' | 'html' | 'excerpt' | 'word_count' | 'created_at' | 'updated_at'>) {
    const keys = Object.keys(d)
    this.db.prepare(`INSERT INTO documents (${keys.join(', ')}) VALUES (${keys.map((k) => `:${k}`).join(', ')})`).run({ ...d })
  }

  updateDoc(id: string, patch: DocPatch) {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined)
    if (!entries.length) return
    const values = entries.map(([, v]) => (typeof v === 'object' ? JSON.stringify(v) : v) as string | number)
    this.db.prepare(`UPDATE documents SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...values, id)
  }

  doc(owner: string, id: string): Doc | undefined {
    return parse(this.db.prepare('SELECT * FROM documents WHERE owner = ? AND id = ?').get(owner, id))
  }

  docByKey(owner: string, key: string): Doc | undefined {
    return key ? parse(this.db.prepare('SELECT * FROM documents WHERE owner = ? AND source_key = ?').get(owner, key)) : undefined
  }

  docs(owner: string): Doc[] {
    return this.db.prepare('SELECT * FROM documents WHERE owner = ? ORDER BY updated_at DESC, id').all(owner).map((row) => parse(row)!)
  }

  deleteDoc(owner: string, id: string) {
    this.db.prepare('DELETE FROM documents WHERE owner = ? AND id = ?').run(owner, id)
  }

  version(docId: string): Version | undefined {
    return this.db.prepare('SELECT html, updated_at, matches FROM versions WHERE doc_id = ?').get(docId) as Version | undefined
  }

  saveVersion(docId: string, { html, updated_at, matches }: Version) {
    this.db.prepare('INSERT OR REPLACE INTO versions (doc_id, html, updated_at, matches) VALUES (?, ?, ?, ?)').run(docId, html, updated_at, matches)
  }

  /** 上次写进飞书文档的内容。换了一篇飞书文档后，之前的记录不再有用 */
  snapshot(docId: string, cloudId: string): Snapshot | undefined {
    const row = this.db.prepare('SELECT snapshot FROM clouds WHERE doc_id = ? AND cloud_id = ?').get(docId, cloudId) as { snapshot: string } | undefined
    return row && JSON.parse(row.snapshot)
  }

  saveSnapshot(docId: string, cloudId: string, snapshot: Snapshot | undefined) {
    if (snapshot) this.db.prepare('INSERT OR REPLACE INTO clouds (doc_id, cloud_id, snapshot) VALUES (?, ?, ?)').run(docId, cloudId, JSON.stringify(snapshot))
    else this.db.prepare('DELETE FROM clouds WHERE doc_id = ?').run(docId)
  }

  // ── 评论 ──

  comments(docId: string): Comment[] {
    return this.db.prepare('SELECT * FROM comments WHERE doc_id = ? ORDER BY created_at, id').all(docId).map(parseComment)
  }

  /** 只能读到自己文档里的评论 */
  comment(owner: string, id: string): Comment | undefined {
    const row = this.db.prepare('SELECT c.* FROM comments c JOIN documents d ON d.id = c.doc_id WHERE d.owner = ? AND c.id = ?').get(owner, id)
    return row && parseComment(row)
  }

  saveComment(c: Comment) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO comments (id, doc_id, kind, quote, label, first, last, state, before, notes, origin, created_at, updated_at)
         VALUES (:id, :doc_id, :kind, :quote, :label, :first, :last, :state, :before, :notes, :origin, :created_at, :updated_at)`,
      )
      .run({ ...c, before: JSON.stringify(c.before), notes: JSON.stringify(c.notes), origin: JSON.stringify(c.origin) })
  }

  deleteComment(id: string) {
    this.db.prepare('DELETE FROM comments WHERE id = ?').run(id)
  }

  failInterrupted() {
    this.db.prepare(`UPDATE documents SET cloud_state = 'failed', cloud_error = '服务重启，转换中断，请重试' WHERE cloud_state = 'publishing'`).run()
  }

  // ── 素材 ──

  assets(docId: string): Asset[] {
    return this.db.prepare('SELECT ref, file, size, width, height FROM assets WHERE doc_id = ?').all(docId) as unknown as Asset[]
  }

  saveAsset(docId: string, a: Asset) {
    this.db
      .prepare('INSERT OR REPLACE INTO assets (doc_id, ref, file, size, width, height) VALUES (?, ?, ?, ?, ?, ?)')
      .run(docId, a.ref, a.file, a.size, a.width, a.height)
  }

  deleteAsset(docId: string, ref: string) {
    this.db.prepare('DELETE FROM assets WHERE doc_id = ? AND ref = ?').run(docId, ref)
  }

  close() {
    this.db.close()
  }
}

function parseComment(row: unknown): Comment {
  const r = row as Omit<Comment, 'before' | 'notes' | 'origin'> & { before: string; notes: string; origin: string }
  return { ...r, before: JSON.parse(r.before), notes: JSON.parse(r.notes), origin: JSON.parse(r.origin) }
}

function parse(row: unknown): Doc | undefined {
  if (!row) return undefined
  const r = row as Omit<Doc, 'cloud_notes'> & { cloud_notes: string }
  return { ...r, cloud_notes: JSON.parse(r.cloud_notes) }
}
