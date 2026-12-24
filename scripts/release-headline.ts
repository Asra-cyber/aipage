/** 发版 PR 的开头（GitHub 显示为标题）写这次更新了什么，内容取自下面的更新日志。从标准输入读 PR 正文，把换好开头的正文写到标准输出 */
import { readFileSync } from 'node:fs'

const DIVIDER = '\n---\n'
const SHOWN = 2

export function headline(notes: string) {
  const groups: { name: string; items: string[] }[] = []
  for (const line of notes.split('\n')) {
    const section = line.match(/^### (.+)/)?.[1]
    if (section) groups.push({ name: section.trim(), items: [] })
    const item = line.match(/^\* (.+)/)?.[1]
    // 去掉范围前缀和末尾的提交链接
    if (item) groups.at(-1)?.items.push(item.replace(/^\*\*.+?:\*\* /, '').replace(/ \(\[[0-9a-f]{7,}\]\(.*$/, '').trim())
  }
  return groups
    .filter((group) => group.items.length)
    .map(({ name, items }) => `${name}：${items.slice(0, SHOWN).join('；')}${items.length > SHOWN ? `，等 ${items.length} 项` : ''}`)
    .join('\n')
}

/** 第一条分隔线后面是 release-please 发版时要读的内容，不能改 */
export function withHeadline(body: string) {
  const text = body.replace(/\r\n/g, '\n')
  const at = text.indexOf(DIVIDER)
  const line = at < 0 ? '' : headline(text.slice(at))
  return line ? line + text.slice(at) : text
}

if (import.meta.main) process.stdout.write(withHeadline(readFileSync(0, 'utf8')))
