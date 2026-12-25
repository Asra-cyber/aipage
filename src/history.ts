import type { Asset, Doc, Store, Via } from './db.ts'

/** 停下来这么久再改，算新的一版 */
const PAUSE = 5 * 60_000
/** 一直在改时，最多隔这么久也另起一版 */
const LONGEST = 30 * 60_000
/** 命令行提交一次会接连上传几个文件，这么久之内的算同一版 */
const UPLOAD = 60_000
/** 每篇文档最多留这么多版 */
const KEEP = 100

/** 修改历史和协作者。每次内容变化后调用 record */
export class History {
  private readonly store: Store

  constructor(store: Store) {
    this.store = store
  }

  /**
   * before 是改之前的文档，新建时没有。filesOf 给出一段 HTML 引用的文件。
   * split 表示这次覆盖了别处的修改，即使是同一个人也要分成两版。
   * onlyFiles 表示源码没有变，正要换掉引用的图片或数据。
   */
  record(before: Doc | undefined, after: Doc, by: string, via: Via, options: { filesOf: (html: string) => string[]; split?: boolean; onlyFiles?: boolean }) {
    const { store } = this
    const { id, html, title, mode, word_count } = after
    const now = Date.now()
    const content = { html, title, mode, word_count }
    const add = () => store.addRevision(id, { ...content, user: by, via, assets: null, created_at: now, updated_at: now })
    if (!before) return add()

    store.updateDoc(id, { updated_by: by })
    if (by !== after.owner) store.contribute(id, by, now)
    let latest = store.latestRevision(id)
    if (!latest) {
      // 有这个功能之前就写好的文档，把原来的内容补成第一版
      const at = before.updated_at
      store.addRevision(id, { html: before.html, title: before.title, mode: before.mode, word_count: before.word_count, user: before.updated_by || before.owner, via: 'web', assets: null, created_at: at, updated_at: at })
      latest = store.latestRevision(id)!
    } else if (!options.split && latest.via === via && latest.user === by && (options.onlyFiles ? now - latest.updated_at < UPLOAD : via === 'web' && now - latest.updated_at < PAUSE && now - latest.created_at < LONGEST)) {
      return store.extendRevision(latest.id, { ...content, updated_at: now })
    }
    const used = new Set(options.filesOf(before.html))
    store.freezeRevision(latest.id, store.assets(id).filter((a) => used.has(a.ref)))
    add()
    store.trimRevisions(id, KEEP)
  }

  /** 旧版本还在用的文件，清理时要留着 */
  files = (docId: string): Asset[] => this.store.revisions(docId).flatMap((r) => r.assets ?? [])
}
