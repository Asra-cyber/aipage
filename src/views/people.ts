import type { Doc, Person } from '../db.ts'
import { html, type Raw } from '../lib/html.ts'
import type { People } from '../library.ts'
import { formatWhen } from './home.ts'

/** 没有头像时用姓名的最后一个字，底色按人固定 */
const TINTS = ['#3370ff', '#0f8f7e', '#d9381e', '#8f5fd0', '#c2700a', '#4c6a92']
const tintOf = (id: string) => TINTS[[...id].reduce((sum, c) => sum + c.codePointAt(0)!, 0) % TINTS.length]!

export const avatar = (person: Person): Raw =>
  person.avatar_url
    ? html`<img class="avatar" src="${person.avatar_url}" alt="" referrerpolicy="no-referrer">`
    : html`<i class="avatar" style="background:${tintOf(person.id)}" aria-hidden="true">${[...person.name].at(-1) ?? '?'}</i>`

const SHOWN = 5

/** 作者在最前面，后面是改过文档的其他人，点开看详情。不知道作者是谁时（本机使用、没有连接飞书）不显示 */
export function avatars({ author, others }: People): Raw {
  const all = [...(author ? [author] : []), ...others]
  if (!all.length) return html``
  const names = all.map((p) => p.name).join('、')
  return html`<button type="button" class="people" data-panel="details" title="${names}" aria-label="作者和协作者：${names}">${all.slice(0, SHOWN).map(avatar)}${all.length > SHOWN && html`<i class="avatar avatar-more">+${all.length - SHOWN}</i>`}</button>`
}

/** 标题下面的一行：头像、作者、最后修改的时间和字数 */
export function byline(doc: Doc, people: People, timeZone: string): Raw {
  const { author, last } = people
  const by = last && author && last.id !== author.id ? `${last.name} ` : ''
  return html`${avatars(people)}${author && html`<b>${author.name}</b>`}<span>${by}${formatWhen(doc.updated_at, timeZone)} 修改，共 ${doc.word_count.toLocaleString('zh-CN')} 字</span>`
}
