import emojiNames from './emoji.json' with { type: 'json' }
import { LANGUAGES } from './languages.ts'

const HUES = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const

const TEXT_COLORS: Record<string, number> = { gray: 7, grey: 7 }
/** 1–6 浅色，7 中灰，8–13 深一级，14 灰，15 浅灰。文字底色、块底色、高亮块底色共用 */
const BACKGROUNDS: Record<string, number> = { 'light-gray': 15, 'light-grey': 15, 'medium-gray': 7, 'medium-grey': 7, gray: 14, grey: 14 }
HUES.forEach((hue, i) => {
  TEXT_COLORS[hue] = i + 1
  BACKGROUNDS[`light-${hue}`] = i + 1
  BACKGROUNDS[hue] = i + 8
  BACKGROUNDS[`medium-${hue}`] = i + 8
})

const normal = (name: string) => name.trim().toLowerCase()
export const textColor = (name: string): number | undefined => TEXT_COLORS[normal(name)]
export const background = (name: string): number | undefined => BACKGROUNDS[normal(name)]

export const TEXT_COLOR_NAMES = [...HUES, 'gray']
export const BACKGROUND_NAMES = HUES.flatMap((h) => [`light-${h}`, h]).concat('light-gray', 'medium-gray', 'gray')

/** 块级底色在接口里用枚举名 */
export const BLOCK_BACKGROUNDS = [
  '', 'LightRedBackground', 'LightOrangeBackground', 'LightYellowBackground', 'LightGreenBackground', 'LightBlueBackground',
  'LightPurpleBackground', 'PaleGrayBackground', 'DarkRedBackground', 'DarkOrangeBackground', 'DarkYellowBackground',
  'DarkGreenBackground', 'DarkBlueBackground', 'DarkPurpleBackground', 'DarkGrayBackground', 'LightGrayBackground',
]

const EMOJI = emojiNames as Record<string, string>
const bare = (char: string) => char.replace(/\uFE0F/g, '')
const EMOJI_IDS = new Map(Object.entries(EMOJI).map(([id, char]) => [bare(char), id]))
export const emojiChar = (id: string | undefined): string | undefined => (id ? EMOJI[id] : undefined)
/** 接受表情字符或飞书的表情 ID */
export const emojiId = (value: string): string | undefined => (EMOJI[value] ? value : EMOJI_IDS.get(bare(value.trim())))

const LANGUAGE_IDS = new Map<string, number>()
for (const [id, [name, highlight]] of Object.entries(LANGUAGES)) {
  for (const key of [name, highlight]) if (key && !LANGUAGE_IDS.has(key.toLowerCase())) LANGUAGE_IDS.set(key.toLowerCase(), Number(id))
}
const ALIASES: Record<string, string> = {
  text: '纯文本', plain: '纯文本', plaintext: '纯文本', txt: '纯文本', js: 'javascript', jsx: 'javascript', mjs: 'javascript', ts: 'typescript', tsx: 'typescript',
  py: 'python', rb: 'ruby', rs: 'rust', golang: 'go', kt: 'kotlin', cs: 'c#', 'c++': 'c++', cc: 'c++', h: 'c', objc: 'objective-c', sh: 'shell', zsh: 'shell',
  console: 'shell', yml: 'yaml', md: 'markdown', html: 'html', vue: 'html', svg: 'xml', docker: 'dockerfile', proto: 'protobuf', tex: 'latex', ps1: 'powershell', make: 'makefile', patch: 'diff',
}
export const languageId = (name: string): number | undefined => {
  const key = normal(name)
  return LANGUAGE_IDS.get(ALIASES[key]?.toLowerCase() ?? key)
}
