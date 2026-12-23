import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Mode, setMeta } from '../format/source.ts'

export const CONTENT_DIR = join(import.meta.dirname, '../../content')
const read = (...path: string[]) => readFileSync(join(CONTENT_DIR, ...path), 'utf8')

export interface Style {
  name: string
  label: string
  /** 适合写什么 */
  fit: string
  look: string
  /** 代表这种风格的底色和文字色，用于选择器 */
  field: string
  on: string
  /** 列表里标记这种风格的小色条，在深浅底色上都要看得清 */
  spine: string
}

export interface Template {
  name: string
  mode: Mode
  label: string
  description: string
  /** 自由排版模板默认搭配的风格 */
  style: string
}

export const STYLES: Style[] = JSON.parse(read('styles', 'index.json'))
export const TEMPLATES: Template[] = JSON.parse(read('templates', 'index.json'))

const BASE_CSS = read('styles', 'base.css')
const CSS = new Map(STYLES.map((s) => [s.name, `${BASE_CSS}\n${read('styles', `${s.name}.css`)}`]))
export const styleCss = (name: string): string => CSS.get(name) ?? ''

/** 模板源码。自由排版的模板可以换风格，飞书文档模板可以换配色 */
export function templateSource(template: Template, look = template.style): string {
  const source = read('templates', template.mode, `${template.name}.html`)
  return look ? setMeta(source, template.mode === 'free' ? 'style' : 'palette', look) : source
}

export const SAMPLES_DIR = join(CONTENT_DIR, 'samples')

/** 第一次打开时的示例：一篇自由排版，一篇飞书文档。最后一篇显示在最前面 */
export const sampleDocs = (): string[] => {
  const story = TEMPLATES.find((t) => t.name === 'story')!
  return [templateSource(story, story.style), readFileSync(join(SAMPLES_DIR, 'intro.html'), 'utf8')]
}
