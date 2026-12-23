import type { Palette } from './palettes.ts'

const FLOWCHART = /^\s*(?:%%[^\n]*\n\s*|---\n[\s\S]*?\n---\s*)*(?:graph|flowchart)\b/
/** 节点 ID 和它的形状。连同标签文字一起匹配，避免把标签里的括号当成节点 */
const NODE = /([\p{L}\p{N}_]+)(\{\{[^\n]*?\}\}|\{[^{}\n]*\}|\(\[[^\n]*?\]\)|\(\([^\n]*?\)\)|\[\([^\n]*?\)\]|\[\[[^\n]*?\]\]|\["[^"\n]*"\]|\[[^\]\n]*\]|\("[^"\n]*"\)|\([^()\n]*\))/gu

/** 按形状把流程图的节点分成普通、判断、起止三类。作者自己写过样式，或者不是流程图时返回 null */
function classify(code: string): [kind: string, ids: string[]][] | null {
  if (!FLOWCHART.test(code) || /^\s*(?:classDef|class|style|linkStyle)\s|:::/m.test(code)) return null
  const groups: Record<'node' | 'decision' | 'terminal', Set<string>> = { node: new Set(), decision: new Set(), terminal: new Set() }
  const body = code.replace(/^\s*(?:subgraph|direction|click|%%)[^\n]*$/gm, '')
  for (const [, id, shape] of body.matchAll(NODE)) {
    groups[/^\{[^{]/.test(shape!) ? 'decision' : /^\((?:\[|\()/.test(shape!) ? 'terminal' : 'node'].add(id!)
  }
  const found = Object.entries(groups).flatMap(([kind, ids]): [string, string[]][] => (ids.size ? [[kind, [...ids]]] : []))
  return found.length ? found : null
}

const append = (code: string, lines: string[]) => `${code.trimEnd()}\n${lines.join('\n')}`

/**
 * 流程图里写明的节点颜色会带进飞书画板，借此让飞书文档里的图用上选定的配色。
 * 时序图、思维导图等不支持自定义颜色。
 */
export function colorFlowchart(code: string, { colors }: Palette): string {
  const light = (name: string) => colors[name]![0]
  const lines = classify(code)?.flatMap(([kind, ids]) => [
    `classDef c${kind} fill:${light(`d-${kind}`)},stroke:${light(`d-${kind}-edge`)},color:${light(`d-${kind}-ink`)}`,
    `class ${ids.join(',')} c${kind}`,
  ])
  return lines ? append(code, [...lines, `linkStyle default stroke:${light('ink-3')}`]) : code
}

/** 网页里只标记类别，颜色由 article.js 按当前的深浅色设置 */
export function tagFlowchart(code: string): string {
  const lines = classify(code)?.flatMap(([kind, ids]) => [`classDef c${kind} stroke-width:1.2px`, `class ${ids.join(',')} c${kind}`])
  return lines ? append(code, lines) : code
}
