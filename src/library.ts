import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Auth, LOCAL_OWNER, type Viewer } from './auth.ts'
import { canSetupInBrowser, type Config } from './config.ts'
import type { Asset, Doc, Person, Revision, Store, Via } from './db.ts'
import { ApiError } from './errors.ts'
import { FeishuApi } from './feishu/api.ts'
import { AuthExpiredError, FeishuError } from './feishu/http.ts'
import { parseFolderLink } from './feishu/link.ts'
import { type Media, publish, requiredCapabilities } from './feishu/publish.ts'
import { applyEditable, type EditNode, EditReader, linesOf, toEditable } from './format/editable.ts'
import { LANGUAGES } from './format/languages.ts'
import { parseCloudDoc } from './format/parse.ts'
import { type AssetInfo, highlight, type Rendered, renderCloudDoc, type RenderOptions } from './format/render.ts'
import { fileNameOf, isLocalRef, type Mode, readSource, setMeta } from './format/source.ts'
import { countWords, documentText, plainText, tocOf, walk } from './format/text.ts'
import { type CloudDoc, type Local, type Problem, type TocItem, Type } from './format/types.ts'
import { applyChanges, type FreeChanges, markRegions } from './free/edit.ts'
import { assembleFree, freeText, inspectFree, needsMermaid } from './free/page.ts'
import { sampleDocs, SAMPLES_DIR, STYLES } from './free/presets.ts'
import { History } from './history.ts'
import { randomCode } from './lib/crypto.ts'
import { extensionOf, mimeOf } from './lib/files.ts'
import { decodeDataUrl, downloadImage, imageSize, MAX_FILE_BYTES, MAX_IMAGE_BYTES, prepareImage } from './media.ts'
import { type Role, type Share, withinLimit } from './sharing.ts'
import { toFeishu } from './switch/to-feishu.ts'
import { toFree } from './switch/to-free.ts'

export const MAX_HTML_BYTES = 5 * 1024 * 1024

export interface Inspection {
  mode: Mode
  style: string
  title: string
  problems: Problem[]
  /** 引用的本地文件 */
  files: string[]
  toc: TocItem[]
  text: string
  /** 仅飞书文档模式 */
  cloud?: CloudDoc
}

/** 在网页上改过的内容。飞书文档提交编辑器里的全部内容，自由排版提交打开时的源码和改过的文字 */
export type Edit = { title: string; content: EditNode[] } | { title?: string; html: string; changes: FreeChanges }

/** 作者、改过文档的其他人，以及最后修改的人 */
export interface People {
  author?: Person
  others: (Person & { last_at: number })[]
  last?: Person
}

/** 这么久之内反复打开，访问记录里算一次 */
const VISIT_GAP = 5 * 60_000
/** 别人刚改过不久，打开编辑时提醒一下 */
const RECENT = 3 * 60_000
/** 刚上传、还没有写进文档的文件，清理时先留着 */
const FRESH_FILE = 60 * 60_000

export interface SaveOptions {
  /** 更新这一篇。调用前要先确认有编辑权限 */
  doc?: Doc
  /** 来源文件标识，相同时更新自己原来的那篇 */
  key?: string
  via?: Via
  /** 编辑过程中不清理文件，删掉的图片还能撤销回来 */
  keepFiles?: boolean
  /** 覆盖了别处的修改，修改历史里单独算一版 */
  split?: boolean
}

export interface PublishOptions {
  /** 另建一篇，而不是更新之前转换的那篇 */
  asNew?: boolean
  /** 飞书文档被人改过也照样覆盖 */
  force?: boolean
  folder?: string
}

export interface SwitchOptions {
  /** 换成自由排版时用的风格 */
  style?: string
  /** 换成飞书文档时用的配色 */
  palette?: string
  /** 切换之后又改过内容时：content 按现在的内容重新排版，layout 用切换之前的那一版 */
  use?: 'content' | 'layout'
}

/** 飞书文档已被删除或不再有权限 */
const GONE = new Set([1770002, 1770003, 1770032])

/** 用户的文档：保存、预览、导出，以及转成飞书文档 */
export class Library {
  private readonly config: Config
  private readonly store: Store
  private readonly auth: Auth
  private readonly history: History

  constructor(config: Config, store: Store, auth: Auth) {
    this.config = config
    this.store = store
    this.auth = auth
    this.history = new History(store)
    store.failInterrupted()
  }

  // ───────────────────────── 权限 ─────────────────────────

  shareOf = (doc: Doc): Share => withinLimit(doc.share, this.config.shareLimit)

  isPublic(id: string): boolean {
    const doc = this.store.docById(id)
    return Boolean(doc && this.shareOf(doc) === 'public')
  }

  /**
   * 这个人能对文档做什么。所有按 id 打开文档的地方都要经过这里。
   * 没有权限和文档不存在的结果一样，不透露文档是否存在。
   */
  async access(viewer: Viewer, id: string): Promise<{ doc: Doc; role: Role } | undefined> {
    const doc = this.store.docById(id)
    if (!doc) return undefined
    if (!viewer.guest && doc.owner === viewer.owner) return { doc, role: 'owner' }
    const share = this.shareOf(doc)
    if (share === 'private') return undefined
    if (viewer.guest) return share === 'public' ? { doc, role: 'reader' } : undefined
    try {
      await this.auth.confirm(viewer)
    } catch (err) {
      if (share === 'public') return { doc, role: 'reader' }
      throw err
    }
    // 向飞书核对可能要一会儿，其间文档可能改过，分享也可能收回了
    const now = this.store.docById(id)
    return now && this.shareOf(now) !== 'private' ? { doc: now, role: now.can_edit ? 'editor' : 'reader' } : undefined
  }

  /** 改分享范围，不算修改内容。收回分享时编辑权限一起收回 */
  setShare(doc: Doc, share: Share, canEdit: boolean): Doc {
    if (this.auth.local && share !== 'private') throw new ApiError(409, 'LOCAL_ONLY', '这个服务只有这台电脑能打开，分享给别人也打不开', '部署到服务器后再分享，或者下载成文件发给对方')
    if (withinLimit(share, this.config.shareLimit) !== share) throw new ApiError(403, 'FORBIDDEN', '管理员没有开放这个分享范围')
    this.store.updateDoc(doc.id, { share, can_edit: share !== 'private' && canEdit })
    return this.store.docById(doc.id)!
  }

  /** 本机使用时作者就是连接的飞书账号，没有连接时为空 */
  person(id: string): Person | undefined {
    if (id !== LOCAL_OWNER) return this.store.person(id)
    const user = this.auth.local ? this.store.onlyUser() : undefined
    return user && { id, name: user.name, avatar_url: user.avatar_url }
  }

  /** 没有登录的访客只看得到作者 */
  people(doc: Doc, viewer: Viewer): People {
    const author = this.person(doc.owner)
    if (viewer.guest) return { author, others: [] }
    const others = this.store.contributors(doc.id).flatMap(({ user, last_at }) => {
      const person = user === doc.owner ? undefined : this.person(user)
      return person ? [{ ...person, last_at }] : []
    })
    return { author, others, last: this.person(doc.updated_by || doc.owner) }
  }

  recordVisit(doc: Doc, viewer: Viewer) {
    if (doc.owner !== viewer.owner) this.store.visit(doc.id, viewer.owner, Date.now(), VISIT_GAP)
  }

  /** 别人几分钟内还在改这篇文档时，返回他的名字 */
  recentEditor(doc: Doc, viewer: Viewer): string | undefined {
    const by = doc.updated_by || doc.owner
    return by !== viewer.owner && Date.now() - doc.updated_at < RECENT ? this.person(by)?.name : undefined
  }

  inspect(html: string): Inspection {
    if (Buffer.byteLength(html) > MAX_HTML_BYTES) throw new ApiError(400, 'INVALID_ARGUMENT', '内容超过 5 MB', '图片和附件放在单独的文件里引用')
    const source = readSource(html)
    const { mode, style } = source
    if (mode === 'free') return { mode, style, ...inspectFree(source), toc: [], text: freeText(source) }
    const cloud = parseCloudDoc(source, this.config.timeZone)
    const files = [...new Set([cloud.cover, ...[...cloud.blocks.values()].map((b) => b.local.src ?? '')].filter(isLocalRef))]
    return {
      mode, style: cloud.palette, title: cloud.title, problems: cloud.problems, files, cloud,
      toc: tocOf(cloud.blocks, cloud.roots), text: documentText(cloud.blocks, cloud.roots),
    }
  }

  // ───────────────────────── 保存 ─────────────────────────

  /** 有问题的内容也会保存，由调用方决定怎么提示；转成飞书文档前必须改好 */
  async save(viewer: Viewer, html: string, options: SaveOptions = {}): Promise<{ doc: Doc; inspection: Inspection }> {
    const inspection = this.inspect(html)
    const { mode, style, title, text } = inspection
    const now = Date.now()
    const content = { html, mode, style, title, excerpt: text.replace(/\s+/g, ' ').trim().slice(0, 140), word_count: countWords(text) }
    const existing = options.doc ?? this.store.docByKey(viewer.owner, options.key ?? '')
    if (existing) {
      if (existing.mode !== mode && existing.owner !== viewer.owner) throw new ApiError(403, 'FORBIDDEN', '只有文档的作者可以切换写作方式')
      // 换了写作方式的内容会整篇替换，先留下原来的那一版
      if (existing.mode !== mode) this.store.saveVersion(existing.id, { html: existing.html, updated_at: existing.updated_at, matches: 0 })
      if (existing.html !== html) {
        this.store.updateDoc(existing.id, { ...content, updated_at: Math.max(now, existing.updated_at + 1) })
        this.record(existing, viewer, options.via ?? 'web', options.split)
      }
      if (!options.keepFiles) await this.pruneAssets(existing.id, inspection.files)
      return { doc: this.store.docById(existing.id)!, inspection }
    }
    const id = randomCode(12)
    this.store.insertDoc({ id, owner: viewer.owner, source_key: options.key ?? '', ...content, created_at: now, updated_at: now })
    this.record(undefined, viewer, options.via ?? 'web', false, id)
    return { doc: this.store.docById(id)!, inspection }
  }

  private record(before: Doc | undefined, viewer: Viewer, via: Via, split = false, id = before!.id) {
    this.history.record(before, this.store.docById(id)!, viewer.owner, via, { filesOf: (html) => this.inspect(html).files, split })
  }

  // ───────────────────────── 修改历史 ─────────────────────────

  revisions = (doc: Doc): Revision[] => this.store.revisions(doc.id)

  /** 某一版当时的样子，用来预览。files 是那一版用到的文件 */
  revision(doc: Doc, id: number): { doc: Doc; files?: Asset[] } | undefined {
    const found = this.store.revision(doc.id, id)
    if (!found) return undefined
    const { html, mode, title, assets } = found
    return { doc: { ...doc, html, mode, title, style: this.inspect(html).style }, ...(assets ? { files: assets } : {}) }
  }

  /** 恢复到某一版。现在的内容也留在历史里，可以再换回来 */
  async restore(viewer: Viewer, doc: Doc, id: number): Promise<Doc> {
    const found = this.store.revision(doc.id, id)
    if (!found) throw new ApiError(404, 'NOT_FOUND', '没有找到这一版')
    const { inspection } = await this.save(viewer, found.html, { doc, via: 'restore', keepFiles: true })
    for (const asset of found.assets ?? []) this.store.saveAsset(doc.id, asset)
    await this.pruneAssets(doc.id, inspection.files)
    return this.store.docById(doc.id)!
  }

  private readonly welcomes = new Map<string, Promise<void>>()

  /** 第一次使用时放入示例文档，创建时间就是这一刻（多人使用时即首次登录）。删掉后不会再出现。同时到达的请求等同一次完成 */
  welcome(viewer: Viewer): Promise<void> {
    let job = this.welcomes.get(viewer.owner)
    if (!job) {
      job = this.addSamples(viewer).catch((err: Error) => console.error('[samples] 没能放入示例文档：', err.message))
      this.welcomes.set(viewer.owner, job)
    }
    return job
  }

  private async addSamples(viewer: Viewer) {
    if (!this.config.samples || !this.store.firstVisit(viewer.owner) || this.store.docs(viewer.owner).length) return
    for (const [i, html] of sampleDocs().entries()) {
      const { doc, inspection } = await this.save(viewer, html)
      for (const ref of inspection.files) await this.saveAsset(doc, ref, await readFile(join(SAMPLES_DIR, ref)))
      // 保证先后顺序：后面的排在前面
      this.store.updateDoc(doc.id, { updated_at: doc.updated_at + i })
    }
  }

  private otherFiles(id: string): string[] {
    const other = this.store.version(id)
    return other ? this.inspect(other.html).files : []
  }

  /** 在飞书文档和自由排版之间切换，只按规则转换。切换之前的版本会留着，没有改过就能原样切回去 */
  async switchMode(viewer: Viewer, doc: Doc, to: Mode, options: SwitchOptions = {}): Promise<{ doc: Doc; lost: string[] }> {
    if (doc.mode === to) return { doc, lost: [] }
    if (doc.cloud_state === 'publishing') throw new ApiError(409, 'BUSY', '正在转成飞书文档，完成后再切换')
    const version = this.store.version(doc.id)
    const other = version && readSource(version.html)
    const before = other?.mode === to ? version : undefined
    const unchanged = before?.matches === doc.updated_at
    if (before && !unchanged && !options.use) {
      throw new ApiError(409, 'EDITED', '上次切换之后内容又改过，需要选择用哪一版', '按现在的内容重新排版用 --use content，用原来的版面用 --use layout')
    }
    const look = to === 'free' ? options.style : options.palette
    const keep = (html: string) => (look ? setMeta(html, to === 'free' ? 'style' : 'palette', look) : html)
    const swap = (html: string, updated_at: number, lost: string[]) => {
      const { mode, style, title, text } = this.inspect(html)
      this.store.updateDoc(doc.id, { html, mode, style, title, excerpt: text.replace(/\s+/g, ' ').trim().slice(0, 140), word_count: countWords(text), updated_at })
      this.store.saveVersion(doc.id, { html: doc.html, updated_at: doc.updated_at, matches: updated_at })
      this.record(doc, viewer, 'switch')
      return { doc: this.store.docById(doc.id)!, lost }
    }
    const now = Math.max(Date.now(), doc.updated_at + 1)
    // 时间也恢复成原来的，这样已经转好的飞书文档不会被当成需要重新同步
    if (before && (unchanged || options.use === 'layout')) return swap(keep(before.html), look ? now : before.updated_at, [])

    const settings = this.store.settings(viewer.owner)
    const source = readSource(doc.html)
    if (to === 'feishu') {
      const { html, lost } = toFeishu(source, options.palette || (before && other!.palette) || settings.palette)
      return swap(html, now, lost)
    }
    const { html, lost } = toFree(parseCloudDoc(source, this.config.timeZone), options.style || (before && other!.style) || settings.style || STYLES[0]!.name, this.config.timeZone)
    const large = this.store.assets(doc.id).filter((a) => a.size > MAX_IMAGE_BYTES)
    return swap(html, now, large.length ? [...lost, `超过 ${MAX_IMAGE_BYTES / 1024 / 1024} MB 的附件`] : lost)
  }

  /** 自由排版换风格 */
  async setStyle(viewer: Viewer, doc: Doc, style: string): Promise<Doc> {
    if (doc.mode !== 'free') throw new ApiError(409, 'FEISHU_MODE', '飞书文档用配色，不用风格')
    return this.setLook(viewer, doc, 'style', style)
  }

  /** 只换外观，不算改过内容：仍然能原样切回另一种写作方式 */
  private async setLook(viewer: Viewer, doc: Doc, name: 'style' | 'palette', value: string): Promise<Doc> {
    const version = this.store.version(doc.id)
    const saved = (await this.save(viewer, setMeta(doc.html, name, value), { doc })).doc
    if (version?.matches === doc.updated_at) this.store.saveVersion(doc.id, { ...version, matches: saved.updated_at })
    return saved
  }

  /** 只有图会把配色带进飞书文档；没有图时换配色不算内容修改，不提示重新同步 */
  async setPalette(viewer: Viewer, doc: Doc, palette: string): Promise<Doc> {
    const { cloud } = this.inspect(doc.html)
    if (!cloud) throw new ApiError(409, 'FREE_MODE', '自由排版的网页用风格，不用配色')
    const synced = doc.cloud_source_at === doc.updated_at && ![...cloud.blocks.values()].some((b) => b.local.diagram || b.local.svg)
    const saved = await this.setLook(viewer, doc, 'palette', palette)
    if (synced) this.store.updateDoc(doc.id, { cloud_source_at: saved.updated_at })
    return this.store.docById(doc.id)!
  }

  async remove(doc: Doc) {
    this.store.deleteDoc(doc.owner, doc.id)
    await rm(this.assetDir(doc.id), { recursive: true, force: true })
  }

  // ───────────────────────── 在网页上编辑 ─────────────────────────

  /** 编辑器打开时的内容。highlights 是每个代码块着色后的样子，按先后排列；languages 是可以选的代码语言 */
  editable(doc: Doc): { content: EditNode; highlights: string[]; languages: string[]; inspection: Inspection } {
    const inspection = this.inspect(doc.html)
    const cloud = inspection.cloud!
    const codes = [...walk(cloud.blocks, cloud.roots)].filter((b) => b.block_type === Type.Code)
    return {
      content: toEditable(cloud, { ...this.renderOptions(doc), palette: cloud.palette }),
      highlights: codes.map((b) => highlight(plainText(b.text), LANGUAGES[b.text!.style?.language ?? 1]?.[1])),
      languages: Object.values(LANGUAGES).map(([name]) => name),
      inspection,
    }
  }

  /** 把一小段 HTML 换成编辑器里的内容，用于插入图片、附件和图表 */
  fragment(doc: Doc, html: string): EditNode[] {
    const cloud = parseCloudDoc(readSource(`<!DOCTYPE html><html><head><title>x</title></head><body>${html}</body></html>`), this.config.timeZone)
    return new EditReader(cloud.blocks, this.config.timeZone, { ...this.renderOptions(doc), palette: doc.style }).nodes(cloud.roots)
  }

  /**
   * 保存网页上的修改。base 是打开编辑器或上次保存时的修改时间，对不上说明别处改过，不能直接覆盖。
   * 编辑过程中不清理文件，删掉的图片还能撤销回来；done 表示编辑结束，这时再清理。
   */
  async saveEdit(viewer: Viewer, doc: Doc, edit: Edit, options: { base: number; force: boolean; done: boolean }): Promise<{ doc: Doc; inspection: Inspection }> {
    const stale = options.base !== doc.updated_at
    if (stale && !options.force) {
      const by = doc.updated_by || doc.owner
      const name = by === viewer.owner ? undefined : this.person(by)?.name
      throw new ApiError(409, 'CHANGED', name ? `${name} 刚刚改过这篇文档` : '这篇文档在别处改过', '载入最新的内容，或者用这里的内容覆盖')
    }
    if ('content' in edit !== (doc.mode === 'feishu')) throw new ApiError(409, 'CHANGED', '这篇文档的写作方式已经改变', '刷新页面后重试')
    const html = 'content' in edit ? applyEditable(doc.html, edit.title, edit.content, this.config.timeZone) : applyChanges(edit.html, edit.changes, edit.title)
    return this.save(viewer, html, { doc, keepFiles: !options.done, split: stale })
  }

  /** 每个问题在编辑器里的第几个顶层节点；标题等不在正文里的问题没有位置 */
  locate({ cloud, problems }: Inspection): (Problem & { at: number[] })[] {
    const starts = cloud ? linesOf(cloud, this.config.timeZone) : []
    return problems.map((p) => ({ ...p, at: [...new Set(p.lines.map((line) => starts.findLastIndex((start) => start <= line)))].filter((i) => i >= 0) }))
  }

  // ───────────────────────── 素材 ─────────────────────────

  assetDir = (id: string) => join(this.config.dataDir, 'assets', id)

  async saveAsset(doc: Doc, ref: string, data: Uint8Array): Promise<Asset> {
    if (!isLocalRef(ref) || ref.length > 1000) throw new ApiError(400, 'INVALID_ARGUMENT', '文件地址不正确')
    // 自由排版的文件全部写进网页，图片也受飞书限制，都不能太大
    const embedded = doc.mode === 'free' || /^image\//.test(mimeOf(ref))
    const limit = embedded ? MAX_IMAGE_BYTES : MAX_FILE_BYTES
    if (data.byteLength > limit) throw new ApiError(400, 'FILE_TOO_LARGE', `文件超过 ${limit / 1024 / 1024} MB：${ref}`, '压缩后再用')
    if (!data.byteLength) throw new ApiError(400, 'INVALID_ARGUMENT', `文件是空的：${ref}`)
    const extension = extensionOf(ref.split(/[?#]/)[0]!).replace(/[^a-z0-9]/g, '').slice(0, 10) || 'bin'
    const file = `${createHash('sha256').update(data).digest('hex').slice(0, 32)}.${extension}`
    const path = join(this.assetDir(doc.id), file)
    await mkdir(this.assetDir(doc.id), { recursive: true })
    if (existsSync(path)) await utimes(path, new Date(), new Date())
    else await writeFile(path, data)
    const asset = { ref, file, size: data.byteLength, ...(await imageSize(path)) }
    this.store.saveAsset(doc.id, asset)
    return asset
  }

  /** 去掉不再引用的文件。修改历史里的旧版本还在用的留着 */
  private async pruneAssets(id: string, files: string[]) {
    const used = new Set([...files, ...this.otherFiles(id)])
    const all = this.store.assets(id)
    const unused = all.filter((a) => !used.has(a.ref))
    for (const a of unused) this.store.deleteAsset(id, a.ref)
    const keep = new Set([...all.filter((a) => used.has(a.ref)), ...this.history.files(id)].map((a) => a.file))
    const dropped = new Set(unused.map((a) => a.file))
    for (const file of await readdir(this.assetDir(id)).catch(() => [])) {
      if (keep.has(file)) continue
      const path = join(this.assetDir(id), file)
      if (dropped.has(file) || Date.now() - (await stat(path)).mtimeMs > FRESH_FILE) await rm(path, { force: true })
    }
  }

  private async dataUrls(id: string, files = this.store.assets(id)): Promise<Map<string, string>> {
    const entries = await Promise.all(
      files.filter((a) => a.size <= MAX_IMAGE_BYTES).map(async (a) => {
        const body = await readFile(join(this.assetDir(id), a.file))
        return [a.ref, `data:${mimeOf(a.file).replace(/;\s*/g, ';')};base64,${body.toString('base64')}`] as const
      }),
    )
    return new Map(entries)
  }

  // ───────────────────────── 显示 ─────────────────────────

  /** data 是直接写进网页的素材，不给时引用服务上的地址 */
  private renderOptions(doc: Doc, data?: Map<string, string>, files = this.store.assets(doc.id)): RenderOptions {
    const assets = new Map(files.map((a) => [a.ref, a]))
    return {
      timeZone: this.config.timeZone,
      asset: (ref): AssetInfo | undefined => {
        const a = assets.get(ref)
        return a && { url: data ? (data.get(ref) ?? '') : `/d/${doc.id}/assets/${a.file}`, size: a.size, width: a.width || undefined, height: a.height || undefined }
      },
    }
  }

  /** 飞书文档模式的正文。inline 时素材直接写进网页，可以离线打开。files 是预览旧版本时用的文件 */
  async article(doc: Doc, opts: { inline?: boolean; files?: Asset[] } = {}): Promise<Rendered & { inspection: Inspection }> {
    const inspection = this.inspect(doc.html)
    const data = opts.inline ? await this.dataUrls(doc.id) : undefined
    return { ...renderCloudDoc(inspection.cloud!, this.renderOptions(doc, data, opts.files)), inspection }
  }

  /** 自由排版模式的完整网页，素材都写在里面。edit 时给可以改的文字加上编号 */
  async freePage(doc: Doc, opts: { edit?: boolean; extraHead?: string; mermaid?: string; files?: Asset[] } = {}): Promise<string> {
    const data = await this.dataUrls(doc.id, opts.files)
    const source = readSource(doc.html)
    return assembleFree(opts.edit ? markRegions(source) : source, (ref) => data.get(ref), (opts.extraHead ?? '') + (needsMermaid(doc.html) ? (opts.mermaid ?? '') : ''))
  }

  /** 导出 Markdown 用的内容。自由排版先按规则换成飞书文档的结构 */
  cloudOf(doc: Doc): CloudDoc {
    const source = readSource(doc.html)
    return parseCloudDoc(doc.mode === 'free' ? readSource(toFeishu(source, '').html) : source, this.config.timeZone)
  }

  /** 文档里引用的本地文件。没有上传或者太大时返回空 */
  async readAsset(doc: Doc, ref: string): Promise<Buffer | undefined> {
    const asset = this.store.assets(doc.id).find((a) => a.ref === ref)
    return asset && asset.size <= MAX_IMAGE_BYTES ? readFile(join(this.assetDir(doc.id), asset.file)) : undefined
  }

  // ───────────────────────── 转成飞书文档 ─────────────────────────

  async publish(viewer: Viewer, doc: Doc, options: PublishOptions): Promise<Doc> {
    if (doc.cloud_state === 'publishing') return doc
    const { cloud, problems, files } = this.inspect(doc.html)
    if (!cloud) throw new ApiError(409, 'FREE_MODE', '自由排版的网页要先切换成飞书文档，才能转换', `运行 aipage switch ${doc.id} feishu，或在网页上切换`)
    const errors = problems.filter((p) => p.level === 'error')
    if (errors.length) {
      const [first] = errors
      throw new ApiError(409, 'HAS_PROBLEMS', `有 ${errors.length} 处内容不符合飞书文档格式：第 ${first!.lines[0]} 行，${first!.message}`, first!.hint)
    }
    const have = new Set(this.store.assets(doc.id).map((a) => a.ref))
    const missing = files.filter((f) => !have.has(f))
    if (missing.length) throw new ApiError(409, 'MISSING_FILES', `还有文件没有上传：${missing.slice(0, 5).join('、')}`, '在编辑模式下点图片或附件的位置上传，或用 aipage push 重新提交')
    const folder = options.folder ? parseFolderLink(options.folder) : undefined
    if (folder === null) throw new ApiError(400, 'INVALID_ARGUMENT', '这不是飞书文件夹的链接', '在飞书云空间打开文件夹，复制地址栏里的链接')
    if (!viewer.user) throw this.loginRequired()

    const status = await this.auth.app.status(this.auth.redirectUri)
    const lacking = status.missing.filter((c) => requiredCapabilities(cloud).includes(c.name))
    if (lacking.length) {
      throw new ApiError(409, 'MISSING_PERMISSION', `飞书应用还没有开通：${lacking.map((c) => c.name).join('、')}`, canSetupInBrowser(this.config) ? `打开后在飞书里点一次确认，再重新登录：${this.config.baseUrl}/auth/connect/open` : `开通并发布后重新登录：${this.auth.app.permissionUrl(lacking)}`)
    }

    const api = new FeishuApi(this.auth.client(viewer.user.open_id))
    const target = options.asNew ? undefined : await this.existingTarget(api, doc, Boolean(options.force))
    if (target === 'current') return doc
    this.store.updateDoc(doc.id, { cloud_state: 'publishing', cloud_stage: '准备中', cloud_progress: 0, cloud_error: '', cloud_notes: [] })
    void this.run(api, viewer.user.open_id, doc, cloud, target, folder)
    return this.store.docById(doc.id)!
  }

  private loginRequired() {
    return new ApiError(401, 'FEISHU_LOGIN_REQUIRED', '转成飞书文档需要先登录飞书', `在浏览器打开 ${this.config.baseUrl}/login 登录飞书`)
  }

  /** 找到要更新的飞书文档。没有变化时返回 current；已被删除时返回 undefined，重新建一篇 */
  private async existingTarget(api: FeishuApi, doc: Doc, force: boolean): Promise<string | 'current' | undefined> {
    if (!doc.cloud_id) return undefined
    let revision: number
    try {
      revision = (await api.document(doc.cloud_id)).revision
    } catch (err) {
      if (err instanceof FeishuError && GONE.has(err.code)) return undefined
      throw err
    }
    // cloud_revision 为 0 说明上次没有写完，那篇是残缺的，直接重写
    const changed = doc.cloud_revision > 0 && revision !== doc.cloud_revision
    if (changed && !force) {
      throw new ApiError(409, 'CLOUD_CHANGED', '飞书文档被修改过，更新会覆盖这些修改', '确认覆盖用 --force，另建一篇用 --new')
    }
    return !changed && !force && doc.cloud_revision > 0 && doc.cloud_source_at === doc.updated_at ? 'current' : doc.cloud_id
  }

  private async run(api: FeishuApi, openId: string, doc: Doc, cloud: CloudDoc, target: string | undefined, folder: string | undefined) {
    try {
      const result = await publish({
        doc: cloud, api, openId, target, folder,
        media: (local, kind) => this.media(doc, local, kind),
        onCreated: (id) => this.store.updateDoc(doc.id, { cloud_id: id, cloud_url: '', cloud_revision: 0, cloud_source_at: 0 }),
        onProgress: (cloud_stage, cloud_progress) => this.store.updateDoc(doc.id, { cloud_stage, cloud_progress }),
      })
      this.store.updateDoc(doc.id, {
        cloud_state: 'ready', cloud_stage: '', cloud_progress: 100, cloud_id: result.docId, cloud_url: result.url,
        cloud_revision: result.revision, cloud_source_at: doc.updated_at, cloud_notes: result.notes,
      })
    } catch (err) {
      console.error(`[publish] ${doc.id} 失败：`, err)
      const message = err instanceof AuthExpiredError ? '飞书登录已过期，请重新登录后再试' : (err as Error).message
      this.store.updateDoc(doc.id, { cloud_state: 'failed', cloud_stage: '', cloud_error: message })
    }
  }

  private async media(doc: Doc, { src = '', svg }: Local, kind: 'image' | 'file'): Promise<Media> {
    if (svg) return prepareImage(Buffer.from(svg), '图.svg')
    if (src.startsWith('data:')) return prepareImage(decodeDataUrl(src), '图片')
    const name = fileNameOf(src) || '图片'
    if (!isLocalRef(src)) return prepareImage(await downloadImage(src, this.auth.local), name)
    const asset = this.store.assets(doc.id).find((a) => a.ref === src)
    if (!asset) throw new Error('文件没有上传')
    const data = await readFile(join(this.assetDir(doc.id), asset.file))
    return kind === 'image' ? prepareImage(data, name) : { name, data }
  }
}
