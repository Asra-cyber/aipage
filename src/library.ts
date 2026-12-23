import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Auth, Viewer } from './auth.ts'
import { canSetupInBrowser, type Config } from './config.ts'
import type { Asset, Doc, Store } from './db.ts'
import { ApiError } from './errors.ts'
import { FeishuApi } from './feishu/api.ts'
import { AuthExpiredError, FeishuError } from './feishu/http.ts'
import { parseFolderLink } from './feishu/link.ts'
import { type Media, publish, requiredCapabilities } from './feishu/publish.ts'
import { parseCloudDoc } from './format/parse.ts'
import { type AssetInfo, type Rendered, renderCloudDoc } from './format/render.ts'
import { fileNameOf, isLocalRef, type Mode, readSource, setMeta } from './format/source.ts'
import { countWords, documentText, tocOf } from './format/text.ts'
import type { CloudDoc, Local, Problem, TocItem } from './format/types.ts'
import { assembleFree, freeText, inspectFree } from './free/page.ts'
import { sampleDocs, SAMPLES_DIR } from './free/presets.ts'
import { randomCode } from './lib/crypto.ts'
import { extensionOf, mimeOf } from './lib/files.ts'
import { decodeDataUrl, downloadImage, imageSize, MAX_FILE_BYTES, MAX_IMAGE_BYTES, prepareImage } from './media.ts'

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

export interface PublishOptions {
  /** 另建一篇，而不是更新之前转换的那篇 */
  asNew?: boolean
  /** 飞书文档被人改过也照样覆盖 */
  force?: boolean
  folder?: string
}

/** 飞书文档已被删除或不再有权限 */
const GONE = new Set([1770002, 1770003, 1770032])

/** 用户的文档：保存、预览、导出，以及转成飞书文档 */
export class Library {
  private readonly config: Config
  private readonly store: Store
  private readonly auth: Auth
  /** 编辑器里还没保存的内容，只用于预览 */
  private readonly drafts = new Map<string, string>()

  constructor(config: Config, store: Store, auth: Auth) {
    this.config = config
    this.store = store
    this.auth = auth
    store.failInterrupted()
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
  async save(viewer: Viewer, html: string, target: { id?: string; key?: string } = {}): Promise<{ doc: Doc; inspection: Inspection }> {
    const inspection = this.inspect(html)
    const { mode, style, title, text } = inspection
    const now = Date.now()
    const content = { html, mode, style, title, excerpt: text.replace(/\s+/g, ' ').trim().slice(0, 140), word_count: countWords(text) }
    const existing = target.id ? this.store.doc(viewer.owner, target.id) : this.store.docByKey(viewer.owner, target.key ?? '')
    if (target.id && !existing) throw new ApiError(404, 'NOT_FOUND', `没有找到文档「${target.id}」`)
    if (existing) {
      if (existing.html !== html) this.store.updateDoc(existing.id, { ...content, updated_at: Math.max(now, existing.updated_at + 1) })
      await this.pruneAssets(existing.id, inspection.files)
      this.drafts.delete(existing.id)
      return { doc: this.store.doc(viewer.owner, existing.id)!, inspection }
    }
    const id = randomCode(12)
    this.store.insertDoc({ id, owner: viewer.owner, source_key: target.key ?? '', ...content, created_at: now, updated_at: now })
    return { doc: this.store.doc(viewer.owner, id)!, inspection }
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

  /** 只有图会把配色带进飞书文档；没有图时换配色不算内容修改，不提示重新同步 */
  async setPalette(viewer: Viewer, doc: Doc, palette: string): Promise<Doc> {
    const { cloud } = this.inspect(doc.html)
    if (!cloud) throw new ApiError(409, 'FREE_MODE', '自由排版的网页用风格，不用配色')
    const synced = doc.cloud_source_at === doc.updated_at && ![...cloud.blocks.values()].some((b) => b.local.diagram || b.local.svg)
    const saved = (await this.save(viewer, setMeta(doc.html, 'palette', palette), { id: doc.id })).doc
    if (synced) this.store.updateDoc(doc.id, { cloud_source_at: saved.updated_at })
    return this.store.doc(doc.owner, doc.id)!
  }

  async remove(doc: Doc) {
    this.store.deleteDoc(doc.owner, doc.id)
    this.drafts.delete(doc.id)
    await rm(this.assetDir(doc.id), { recursive: true, force: true })
  }

  setDraft(doc: Doc, html: string): Inspection {
    const inspection = this.inspect(html)
    if (this.drafts.size > 50) this.drafts.delete(this.drafts.keys().next().value!)
    this.drafts.set(doc.id, html)
    return inspection
  }

  modeOf = (doc: Doc, draft: boolean): Mode => (draft && this.drafts.has(doc.id) ? readSource(this.drafts.get(doc.id)!).mode : doc.mode)

  private htmlOf = (doc: Doc, draft: boolean) => (draft ? this.drafts.get(doc.id) : undefined) ?? doc.html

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
    if (!existsSync(path)) await writeFile(path, data)
    const asset = { ref, file, size: data.byteLength, ...(await imageSize(path)) }
    this.store.saveAsset(doc.id, asset)
    return asset
  }

  private async pruneAssets(id: string, used: string[]) {
    const all = this.store.assets(id)
    const unused = all.filter((a) => !used.includes(a.ref))
    for (const a of unused) this.store.deleteAsset(id, a.ref)
    const keep = new Set(all.filter((a) => !unused.includes(a)).map((a) => a.file))
    for (const a of unused) if (!keep.has(a.file)) await rm(join(this.assetDir(id), a.file), { force: true })
  }

  private async dataUrls(id: string): Promise<Map<string, string>> {
    const entries = await Promise.all(
      this.store.assets(id).filter((a) => a.size <= MAX_IMAGE_BYTES).map(async (a) => {
        const body = await readFile(join(this.assetDir(id), a.file))
        return [a.ref, `data:${mimeOf(a.file).replace(/;\s*/g, ';')};base64,${body.toString('base64')}`] as const
      }),
    )
    return new Map(entries)
  }

  // ───────────────────────── 显示 ─────────────────────────

  /** 飞书文档模式的正文。inline 时素材直接写进网页，可以离线打开 */
  async article(doc: Doc, opts: { inline?: boolean; draft?: boolean } = {}): Promise<Rendered & { inspection: Inspection }> {
    const inspection = this.inspect(this.htmlOf(doc, Boolean(opts.draft)))
    const data = opts.inline ? await this.dataUrls(doc.id) : undefined
    const assets = new Map(this.store.assets(doc.id).map((a) => [a.ref, a]))
    const asset = (ref: string): AssetInfo | undefined => {
      const a = assets.get(ref)
      return a && { url: data ? (data.get(ref) ?? '') : `/d/${doc.id}/assets/${a.file}`, size: a.size, width: a.width || undefined, height: a.height || undefined }
    }
    return { ...renderCloudDoc(inspection.cloud!, { timeZone: this.config.timeZone, asset }), inspection }
  }

  /** 自由排版模式的完整网页，素材都写在里面 */
  async freePage(doc: Doc, opts: { draft?: boolean; extraHead?: string } = {}): Promise<string> {
    const data = await this.dataUrls(doc.id)
    return assembleFree(readSource(this.htmlOf(doc, Boolean(opts.draft))), (ref) => data.get(ref), opts.extraHead)
  }

  // ───────────────────────── 转成飞书文档 ─────────────────────────

  async publish(viewer: Viewer, doc: Doc, options: PublishOptions): Promise<Doc> {
    if (doc.cloud_state === 'publishing') return doc
    const { cloud, problems, files } = this.inspect(doc.html)
    if (!cloud) throw new ApiError(409, 'FREE_MODE', '自由排版的网页不能转成飞书文档', '只有飞书文档模式写的内容可以转换')
    const errors = problems.filter((p) => p.level === 'error')
    if (errors.length) {
      const [first] = errors
      throw new ApiError(409, 'HAS_PROBLEMS', `有 ${errors.length} 处内容不符合飞书文档格式：第 ${first!.lines[0]} 行，${first!.message}`, first!.hint)
    }
    const have = new Set(this.store.assets(doc.id).map((a) => a.ref))
    const missing = files.filter((f) => !have.has(f))
    if (missing.length) throw new ApiError(409, 'MISSING_FILES', `还有文件没有上传：${missing.slice(0, 5).join('、')}`, '在编辑页上传，或用 aipage push 重新提交')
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
    return this.store.doc(doc.owner, doc.id)!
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
