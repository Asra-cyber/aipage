const KINDS = new Set(['docx', 'wiki', 'docs', 'doc', 'sheets', 'base', 'bitable', 'slides', 'mindnotes', 'file'])
const HOSTS = ['feishu.cn', 'larkoffice.com', 'larksuite.com']

export interface FeishuLink {
  kind: string
  token: string
  /** 去掉查询参数的规范链接 */
  url: string
}

function parse(input: string): URL | null {
  if (!URL.canParse(input.trim())) return null
  const url = new URL(input.trim())
  return /^https?:$/.test(url.protocol) && HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`)) ? url : null
}

/** 只解析、不请求该地址；不是飞书文档链接时返回 null */
export function parseFeishuLink(input: string): FeishuLink | null {
  const url = parse(input)
  const [, kind = '', token = ''] = url?.pathname.match(/^\/(?:space\/)?([a-z]+)\/([A-Za-z0-9_-]{10,64})\/?$/) ?? []
  return url && KINDS.has(kind) ? { kind, token, url: `https://${url.hostname}/${kind}/${token}` } : null
}

/** 云空间文件夹链接里的 token */
export const parseFolderLink = (input: string): string | null =>
  parse(input)?.pathname.match(/^\/drive\/folder\/([A-Za-z0-9_-]{10,64})\/?$/)?.[1] ?? null
