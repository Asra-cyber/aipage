import { crc32, deflateRawSync } from 'node:zlib'

export interface ZipEntry {
  /** 用 / 分隔的路径 */
  name: string
  data: Uint8Array
}

/** 打包成 zip。文件名按 UTF-8 写入，中文不会乱码 */
export function zip(entries: ZipEntry[], now = new Date()): Buffer {
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
  const files: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const { name, data } of entries) {
    const path = Buffer.from(name)
    const packed = deflateRawSync(data)
    const deflated = packed.length < data.length
    const body = deflated ? packed : Buffer.from(data)
    // 本地文件头和目录里相同的一段：版本、标志（UTF-8）、压缩方式、时间、校验、大小、文件名长度
    const info = Buffer.alloc(26)
    info.writeUInt16LE(20, 0)
    info.writeUInt16LE(0x0800, 2)
    info.writeUInt16LE(deflated ? 8 : 0, 4)
    info.writeUInt16LE(time, 6)
    info.writeUInt16LE(date, 8)
    info.writeUInt32LE(crc32(data), 10)
    info.writeUInt32LE(body.length, 14)
    info.writeUInt32LE(data.length, 18)
    info.writeUInt16LE(path.length, 22)
    files.push(Buffer.from('PK\x03\x04', 'latin1'), info, path, body)
    const tail = Buffer.alloc(14)
    // 标明在 Unix 上创建，权限是 644。写成 Windows 的话，旧版 unzip 会把中文名当成别的编码
    tail.writeUInt32LE((0o100644 << 16) >>> 0, 6)
    tail.writeUInt32LE(offset, 10)
    directory.push(Buffer.from('PK\x01\x02\x14\x03', 'latin1'), info, tail, path)
    offset += 30 + path.length + body.length
  }
  const listing = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06', 'latin1')
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(listing.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...files, listing, end])
}
