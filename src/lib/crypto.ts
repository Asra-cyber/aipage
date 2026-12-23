import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

/** AES-256-GCM，输出 iv(12) + tag(16) + 密文 的 base64url */
export function encrypt(plain: string, key: Buffer): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
}

/** 密文被篡改或密钥不匹配时返回 null */
export function decrypt(sealed: string, key: Buffer): string | null {
  try {
    const raw = Buffer.from(sealed, 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
    decipher.setAuthTag(raw.subarray(12, 28))
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url')

/** 便于在命令行里输入和核对的代码：只有小写字母和数字，去掉了易混淆的 0 o 1 l i */
export const randomCode = (length: number) =>
  Array.from({ length }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('')
const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789'

export const digest = (value: string, key: Buffer) => createHmac('sha256', key).update(value).digest('base64url')

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
