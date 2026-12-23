/** 飞书文档能内嵌的网站 → 接口里的类型编号 */
const TYPES: [host: string, type: number][] = [
  ['bilibili.com', 1], ['ixigua.com', 2], ['youku.com', 3], ['airtable.com', 4], ['map.baidu.com', 5], ['amap.com', 6],
  ['figma.com', 8], ['modao.cc', 9], ['canva.com', 10], ['canva.cn', 10], ['codepen.io', 11], ['wenjuan.feishu.cn', 12], ['jinshuju.net', 13],
]

export const iframeType = (src: string): number | undefined => {
  const host = new URL(src).hostname
  return TYPES.find(([h]) => host === h || host.endsWith(`.${h}`))?.[1]
}

/** 网页预览允许加载的内嵌站点，用于页面的 frame-src 策略 */
export const EMBED_HOSTS = [
  'player.bilibili.com', 'www.ixigua.com', 'player.youku.com', 'airtable.com', 'map.baidu.com', 'www.amap.com', 'www.figma.com',
  'embed.figma.com', 'modao.cc', 'www.canva.com', 'www.canva.cn', 'codepen.io', 'wenjuan.feishu.cn', 'jinshuju.net',
]

/** 把常见的分享链接换成对应站点的嵌入地址 */
export function embedUrl(href: string): string | null {
  const url = new URL(href)
  const bvid = url.hostname.endsWith('bilibili.com') && url.pathname.match(/\/video\/(BV\w+)/)?.[1]
  if (bvid) return `https://player.bilibili.com/player.html?bvid=${bvid}&autoplay=0`
  if (url.hostname === 'www.figma.com' && !url.pathname.startsWith('/embed')) {
    return `https://www.figma.com/embed?embed_host=share&url=${encodeURIComponent(href)}`
  }
  const pen = url.hostname === 'codepen.io' && url.pathname.match(/^\/([^/]+)\/pen\/(\w+)/)
  if (pen) return `https://codepen.io/${pen[1]}/embed/${pen[2]}?default-tab=result`
  return url.protocol === 'https:' && EMBED_HOSTS.includes(url.hostname) ? href : null
}
