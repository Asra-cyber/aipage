/** 右上角菜单里的面板。打开时才向服务要内容，看到的总是最新的 */
import type { Doc, Person, Revision, Via, Visit } from '../db.ts'
import { html, type Raw, raw } from '../lib/html.ts'
import type { People } from '../library.ts'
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

export function historyPanel({ doc, revisions, personOf, timeZone }: { doc: Doc; revisions: Revision[]; personOf: (id: string) => Person | undefined; timeZone: string }): string {
  if (!revisions.length) return html`<h2>修改历史</h2><p>从下一次修改开始，这里会留下每一版。</p>`.value
  return html`
<h2>修改历史</h2>
<div class="history">
  <ol class="history-list" aria-label="各个版本">${revisions.map((r, i) => {
    const person = personOf(r.user)
    return html`<li><button type="button" data-revision="${r.id}" ${i === 0 && raw('aria-current="true" data-latest')}><b>${formatWhen(r.updated_at, timeZone)}${i === 0 && html`<em>现在</em>`}</b><span>${person && html`${avatar(person)}${person.name}`}<small>${[VIA_LABELS[r.via], `${r.word_count.toLocaleString('zh-CN')} 字`].filter(Boolean).join('，')}</small></span></button></li>`
  })}</ol>
  <iframe class="history-frame" title="这一版的内容" src="/d/${doc.id}/raw?revision=${revisions[0]!.id}"></iframe>
</div>
<div class="dialog-actions"><p class="muted">恢复后，现在的内容也会留在历史里。最多保留最近 100 版。</p><button type="button" class="button button-primary" id="restore" disabled>恢复到这一版</button></div>`.value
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
    <div class="alert" id="share-confirm" hidden>公开后，拿到链接的任何人不用登录就能看到全文、图片和附件，也能看到你的姓名。之后的修改会马上显示出来。<button type="button" class="button button-danger" id="share-public">确认公开</button></div>
  </form>
  ${copyable(url)}
  <p class="muted" id="share-note" role="status"></p>`}
</dialog>`
}
