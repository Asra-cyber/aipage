/** 右上角菜单里的面板。打开时才向服务要内容，看到的总是最新的 */
import type { Doc, Person, Revision, Via, Visit } from '../db.ts'
import { html, type Raw, raw } from '../lib/html.ts'
import type { Library, People } from '../library.ts'
import { type Role, type Share, SHARE_LABELS } from '../sharing.ts'
import { formatWhen, modeLabel } from './home.ts'
import { copyable } from './layout.ts'
import { avatar } from './people.ts'

const row = (person: Person | undefined, note: string, fallback: Raw | string = '未知用户'): Raw =>
  html`<li class="person">${person ? html`${avatar(person)}<b>${person.name}</b>` : html`<i class="avatar avatar-more">?</i><b>${fallback}</b>`}<small>${note}</small></li>`

const ROLE_LABELS: Record<Role, string> = { owner: '作者，可以管理', editor: '可以编辑', reader: '只能查看' }

/** 一句话说明谁能看、谁能改 */
function accessText(share: Share, canEdit: boolean): string {
  if (share === 'private') return '其他人拿到链接也打不开'
  const members = canEdit ? '能登录这个服务的人可以编辑' : '能登录这个服务的人可以查看和评论'
  return share === 'members' ? `拿到链接后，${members}` : `拿到链接的任何人都能查看，${canEdit ? members : '登录后可以评论'}`
}

export function detailsPanel({ doc, role, share, people, local, guest, timeZone }: { doc: Doc; role: Role; share: Share; people: People; local: boolean; guest: boolean; timeZone: string }): string {
  const { author, others, last } = people
  return html`
<h2>文档详情</h2>
<dl class="doc-facts">
  ${author && html`<dt>作者</dt><dd><ul>${row(author, '')}</ul></dd>`}
  ${!guest && !local && html`<dt>协作者</dt><dd>${others.length ? html`<ul>${others.map((p) => row(p, `${formatWhen(p.last_at, timeZone)} 修改`))}</ul>` : '还没有其他人修改过'}</dd>`}
  <dt>权限</dt><dd>${local ? html`只有这台电脑能打开` : html`${SHARE_LABELS[share]}<small>${accessText(share, doc.can_edit)}</small>`}</dd>
  ${!local && html`<dt>你</dt><dd>${ROLE_LABELS[role]}</dd>`}
  <dt>创建</dt><dd>${formatWhen(doc.created_at, timeZone)}</dd>
  <dt>最近修改</dt><dd>${formatWhen(doc.updated_at, timeZone)}${last && html`<small>${last.name}</small>`}</dd>
  <dt>内容</dt><dd>${modeLabel(doc)}，共 ${doc.word_count.toLocaleString('zh-CN')} 字</dd>
</dl>
${role === 'owner' && html`<div class="dialog-actions"><button type="button" class="button" data-panel="history">修改历史</button>${!local && html`<button type="button" class="button" data-panel="visits">访问记录</button><button type="button" class="button button-primary" data-share-open>修改权限</button>`}</div>`}`.value
}

const VIA_LABELS: Record<Via, string> = { web: '', cli: '通过命令行提交', switch: '切换写作方式', restore: '恢复旧版本' }

/** 每一版一行，点开看这次改了哪些地方。改动的内容点开时才取，见 changesPanel */
export function historyPanel({ revisions, latest, personOf, timeZone }: { revisions: Revision[]; latest: string; personOf: (id: string) => Person | undefined; timeZone: string }): string {
  if (!revisions.length) return html`<h2>修改历史</h2><p>从下一次修改开始，这里会留下每一版。</p>`.value
  return html`
<h2>修改历史</h2>
<div class="history">${revisions.map((r, i) => {
    const person = personOf(r.user)
    const more = r.word_count - (revisions[i + 1]?.word_count ?? r.word_count)
    const note = [VIA_LABELS[r.via], more > 0 ? `多 ${more} 字` : more < 0 ? `少 ${-more} 字` : ''].filter(Boolean).join('，')
    return html`
  <details class="revision" data-revision="${r.id}" ${i === 0 && 'open'}><summary>${person ? avatar(person) : html`<i class="avatar avatar-more">?</i>`}<b>${person?.name}</b><span>${formatWhen(r.updated_at, timeZone)}</span>${i === 0 && html`<em>现在</em>`}<small>${note}</small></summary><div class="revision-body">${i === 0 && raw(latest)}</div></details>`
  })}
</div>
<p class="muted history-note">恢复后，现在的内容也会留在历史里。最多保留最近 100 版。</p>`.value
}

/** 最多列出这么多处，再多就去看全文 */
const MAX_EDITS = 120

/** 某一版比前一版改了哪些地方，只列改动，不显示全文 */
export function changesPanel({ doc, revision, previous, changes, files, latest }: { doc: Doc; latest: boolean } & NonNullable<ReturnType<Library['comparison']>>): string {
  const { edits, moved, restyled } = changes ?? { edits: [], moved: 0, restyled: 0 }
  const notes = [
    previous && previous.mode !== revision.mode && `从${revision.mode === 'free' ? '飞书文档换成自由排版' : '自由排版换成飞书文档'}`,
    files.length > 0 && `换了文件：${files.join('、')}`,
    moved > 0 && `${moved} 段只换了位置`,
    restyled > 0 && previous?.mode === revision.mode && `${restyled} 段只改了格式`,
    edits.length > MAX_EDITS && `改动很多，这里只列出前 ${MAX_EDITS} 处`,
  ].filter((x) => typeof x === 'string')
  let place = ''
  return html`
${!previous ? html`<p>这是留下来的第一版，共 ${revision.word_count.toLocaleString('zh-CN')} 字。</p>` : !edits.length && !notes.length ? html`<p>文字没有变化，只调整了样式。</p>` : ''}
${edits.length > 0 && html`<ul class="diff">${edits.slice(0, MAX_EDITS).map((e) => {
    const heading = e.place && e.place !== place && html`<li class="diff-place">${e.place}</li>`
    place = e.place
    return html`${heading}<li class="diff-${e.kind}">${e.parts.map(([kind, text]) => (kind === 'same' ? text : kind === 'cut' ? html`<del>${text}</del>` : html`<ins>${text}</ins>`))}</li>`
  })}</ul>`}
${notes.map((n) => html`<p>${n}</p>`)}
<div class="revision-actions"><a class="text-button" href="/d/${doc.id}/raw?revision=${revision.id}" target="_blank">查看这一版全文</a>${!latest && html`<button type="button" class="text-button" data-restore="${revision.id}">恢复到这一版</button>`}</div>`.value
}

export function visitsPanel({ visits, personOf, timeZone }: { visits: Visit[]; personOf: (id: string) => Person | undefined; timeZone: string }): string {
  const people = visits.filter((v) => v.user)
  const note = (v: Visit) => `${v.count} 次，最近 ${formatWhen(v.last_at, timeZone)}`
  const guests = visits.find((v) => !v.user)
  return html`
<h2>访问记录</h2>
${visits.length ? html`<p>${people.length ? `${people.length} 位登录的用户看过` : '还没有登录的用户看过'}${guests && '，另外还有没登录的访客'}。</p>` : html`<p>还没有其他人打开过。分享之后，看过的人会出现在这里。</p>`}
<ul class="visits">${people.map((v) => row(personOf(v.user), note(v)))}${guests && row(undefined, note(guests), '没有登录的访客')}</ul>`.value
}

const OPTIONS: [Share, string][] = [['private', '链接发给别人也打不开'], ['members', '拿到链接，并且能用飞书登录这个服务的人。可以评论，也能看到已有的评论'], ['public', '拿到链接就能看，不用登录。登录后能看到和发表评论']]

/** 所有者改分享范围。选公开时要再确认一次 */
export function shareDialog({ doc, share, limit, local, url }: { doc: Doc; share: Share; limit: Share; local: boolean; url: string }): Raw {
  const locked = (s: Share) => OPTIONS.findIndex(([x]) => x === s) > OPTIONS.findIndex(([x]) => x === limit)
  return html`
<dialog class="dialog" id="share" data-share="${share}" aria-labelledby="share-title">
  <button type="button" class="dialog-close" data-close aria-label="关闭">×</button>
  <h2 id="share-title">分享</h2>
  ${local
    ? html`<p>现在这个服务只有这台电脑能打开，把链接发给别人也没有用。想分享，可以：</p>
  <ul class="share-local"><li>在右上角的菜单里下载成 HTML 或 Markdown，把文件发给对方</li><li>转成飞书文档，在飞书里分享</li><li>把服务部署到服务器，见<a href="https://github.com/Asra-cyber/aipage#部署给多人使用" target="_blank" rel="noopener noreferrer">说明</a></li></ul>`
    : html`<form id="share-form">
    <fieldset class="share-options"><legend>谁能打开</legend>
      ${OPTIONS.map(([value, note]) => html`<label><input type="radio" name="share" value="${value}" autocomplete="off" ${value === share && 'checked'} ${locked(value) && 'disabled'}><b>${SHARE_LABELS[value]}</b><small>${locked(value) ? '管理员没有开放' : note}</small></label>`)}
    </fieldset>
    <label class="share-edit" id="share-edit" ${share === 'private' && 'hidden'}><input type="checkbox" name="can_edit" autocomplete="off" ${doc.can_edit && 'checked'}><b>登录的人可以编辑</b><small>没有登录的人始终只能看。别人的每次修改都会留在修改历史里</small></label>
    <div class="alert" id="share-confirm" hidden>公开后，拿到链接的任何人不用登录就能看到全文、图片和附件，但看不到你的姓名和头像。之后的修改会马上显示出来。<button type="button" class="button button-danger" id="share-public">确认公开</button></div>
  </form>
  ${copyable(url)}
  <p class="muted" id="share-note" role="status"></p>`}
</dialog>`
}
