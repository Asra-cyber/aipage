import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PALETTES } from './format/palettes.ts'
import type { Mode } from './format/source.ts'
import { CONTENT_DIR, STYLES, TEMPLATES } from './free/presets.ts'

const read = (name: string) => readFileSync(join(CONTENT_DIR, name), 'utf8').trim()
const PARTS = { feishu: read('guide-feishu.md'), free: read('guide-free.md'), cli: read('guide-cli.md'), chat: read('guide-chat.md') }

const templates = (mode: Mode) =>
  TEMPLATES.filter((t) => t.mode === mode)
    .map((t) => `- \`${t.name}\` ${t.label}：${t.description}${t.style ? `默认搭配 ${t.style}。` : ''}`)
    .join('\n')
const styles = () => STYLES.map((s) => `- \`${s.name}\` ${s.label}：${s.look}适合${s.fit}。`).join('\n')

/** 给 AI 看的写作说明。chat 用于复制到没有命令行的对话里 */
export function guide(opts: { mode: Mode; style: string; palette: string; chosen: boolean; chat: boolean }): string {
  const picked = STYLES.find((s) => s.name === opts.style)
  const preference = picked
    ? `用户选定了「${picked.label}」风格，写 \`<meta name="style" content="${picked.name}">\`，不要换成别的。`
    : '用户没有指定风格。先想清楚内容和读者，再选最合适的一种，或自己设计。'
  const hue = PALETTES.find((p) => p.name === opts.palette)
  const palette = hue
    ? `用户选定了「${hue.label}」，写 \`<meta name="palette" content="${hue.name}">\`，不要换成别的。`
    : `按内容和读者选一套；拿不准时不写，默认是${PALETTES[0]!.label}。`
  const current = opts.chosen
    ? `用户当前选择的模式是**${opts.mode === 'feishu' ? '飞书文档' : '自由排版'}**，按下面的说明写。用户这次明确要求另一种时，运行 \`aipage guide ${opts.mode === 'feishu' ? 'free' : 'feishu'}\` 查看对应的说明。`
    : ''
  return [
    opts.chat ? '' : current,
    PARTS[opts.mode].replace('{{styles}}', styles).replace('{{preference}}', preference)
      .replace('{{palettes}}', PALETTES.map((p) => `- \`${p.name}\` ${p.label}（${p.scheme}）：${p.look}适合${p.fit}。`).join('\n'))
      .replace('{{palette}}', palette).replace('{{templates}}', opts.chat ? '' : `\n## 模板\n\n\`aipage new <文件> --template <名称>\` 会生成一份可以直接改的示例：\n\n${templates(opts.mode)}\n`),
    opts.chat ? PARTS.chat : PARTS.cli,
  ]
    .filter(Boolean)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .concat('\n')
}
