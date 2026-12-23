import { lookup } from 'node:dns/promises'
import { readFile } from 'node:fs/promises'
import { BlockList, isIP } from 'node:net'
import sharp from 'sharp'
import type { Media } from './feishu/publish.ts'

/** 图片的上限，也是写进导出网页的单个文件上限 */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024
/** 附件的上限。超过 20 MB 的分片上传到飞书，不写进导出的网页 */
export const MAX_FILE_BYTES = 200 * 1024 * 1024

const KEEP = new Set(['png', 'jpeg', 'gif', 'webp'])

/** 飞书文档支持的图片原样上传，SVG 等其他格式转成 PNG */
export async function prepareImage(data: Uint8Array, name: string): Promise<Media> {
  const info = await sharp(data).metadata().catch(() => null)
  if (!info?.format || !info.width || !info.height) throw new Error('不是能识别的图片')
  const { width, height } = info.autoOrient ?? info
  if (KEEP.has(info.format)) return { name, data, width, height }
  // SVG 按两倍尺寸输出，在高分屏上才清晰
  const scale = info.format === 'svg' ? 2 : 1
  const png = await sharp(data, scale === 2 ? { density: 144 } : {}).png().toBuffer({ resolveWithObject: true })
  return { name: `${name.replace(/\.\w+$/, '')}.png`, data: png.data, width: png.info.width, height: png.info.height, shown: width }
}

export async function imageSize(path: string): Promise<{ width: number; height: number }> {
  const info = await sharp(path).metadata().catch(() => null)
  const { width = 0, height = 0 } = info?.autoOrient ?? info ?? {}
  return { width, height }
}

const PRIVATE = new BlockList()
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) {
  PRIVATE.addSubnet(net, bits, 'ipv4')
}
for (const [net, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) PRIVATE.addSubnet(net, bits, 'ipv6')

/** 内网地址只允许在本机使用时访问，避免公开部署的服务被用来探测内网 */
async function assertPublic(url: URL) {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address)
  for (const address of addresses) {
    const plain = address.replace(/^::ffff:(?=\d+\.)/i, '')
    if (PRIVATE.check(plain, isIP(plain) === 6 ? 'ipv6' : 'ipv4')) throw new Error('不能使用内网地址的图片')
  }
}

export async function downloadImage(href: string, allowPrivate: boolean): Promise<Uint8Array> {
  let url = new URL(href)
  for (let hop = 0; hop < 5; hop++) {
    if (!allowPrivate) await assertPublic(url)
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30_000) }).catch(() => {
      throw new Error('图片下载失败，检查网络或地址')
    })
    const next = res.status >= 300 && res.status < 400 && res.headers.get('location')
    if (next) {
      url = new URL(next, url)
      if (!/^https?:$/.test(url.protocol)) break
      continue
    }
    if (!res.ok || !res.body) throw new Error(`图片下载失败（HTTP ${res.status}）`)
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of res.body) {
      size += chunk.byteLength
      if (size > MAX_IMAGE_BYTES) throw new Error('图片超过 20 MB')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }
  throw new Error('图片地址的跳转次数过多')
}

export const readMedia = async (path: string): Promise<Uint8Array> => readFile(path)

export function decodeDataUrl(url: string): Uint8Array {
  const [, base64, body = ''] = url.match(/^data:[^,]*?(;base64)?,(.*)$/s) ?? []
  return base64 ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body))
}
