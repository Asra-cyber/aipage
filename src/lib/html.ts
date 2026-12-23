const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

/** 转义后可安全用于元素内容与带引号的属性值 */
export const esc = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c]!)

export class Raw {
  readonly value: string
  constructor(value: string) {
    this.value = value
  }
  toString() {
    return this.value
  }
}

export const raw = (value: string) => new Raw(value)

type Part = Raw | string | number | null | undefined | false | Part[]

const render = (part: Part): string => {
  if (part === null || part === undefined || part === false) return ''
  if (Array.isArray(part)) return part.map(render).join('')
  return part instanceof Raw ? part.value : esc(part)
}

/** 模板标签：插值默认转义，只有 raw() 或嵌套的 html`` 会原样输出 */
export const html = (strings: TemplateStringsArray, ...parts: Part[]): Raw =>
  new Raw(strings.reduce((out, s, i) => out + s + (i < parts.length ? render(parts[i]) : ''), ''))
