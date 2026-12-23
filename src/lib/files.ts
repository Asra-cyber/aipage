import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'

const MIME: Record<string, string> = {
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  bmp: 'image/bmp', svg: 'image/svg+xml', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', pdf: 'application/pdf',
}

export const mimeOf = (name: string) => MIME[extensionOf(name)] ?? 'application/octet-stream'

export const extensionOf = (name: string) => name.split('.').pop()!.toLowerCase()

/** 支持 ETag 与 Range（音视频拖动进度需要） */
export async function fileResponse(path: string, req: Request, headers: Record<string, string> = {}): Promise<Response> {
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) return new Response('Not Found', { status: 404 })
  const etag = `"${info.size.toString(36)}-${Math.round(info.mtimeMs).toString(36)}"`
  const base: Record<string, string> = {
    'content-type': mimeOf(path),
    'cache-control': 'private, no-cache',
    'accept-ranges': 'bytes',
    etag,
    ...headers,
  }
  if (req.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: base })

  const range = req.headers.get('range')?.match(/^bytes=(\d*)-(\d*)$/)
  let start = 0
  let end = info.size - 1
  let status = 200
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1])
      if (range[2]) end = Math.min(end, Number(range[2]))
    } else {
      start = Math.max(0, info.size - Number(range[2]))
    }
    if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${info.size}` } })
    status = 206
    base['content-range'] = `bytes ${start}-${end}/${info.size}`
  }
  base['content-length'] = String(info.size === 0 ? 0 : end - start + 1)
  if (req.method === 'HEAD' || info.size === 0) return new Response(null, { status, headers: base })
  return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, { status, headers: base })
}
