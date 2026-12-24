/** 分享范围：只有所有者、拿到链接并能登录这个服务的人、拿到链接的任何人。从严到宽排列 */
export const SHARES = ['private', 'members', 'public'] as const
export type Share = (typeof SHARES)[number]

/** 对一篇文档能做什么，后面的包含前面的 */
export const ROLES = ['reader', 'editor', 'owner'] as const
export type Role = (typeof ROLES)[number]
export const allows = (role: Role, need: Role) => ROLES.indexOf(role) >= ROLES.indexOf(need)

/** 实际生效的范围，不超过管理员允许的 */
export const withinLimit = (share: Share, limit: Share): Share => SHARES[Math.min(SHARES.indexOf(share), SHARES.indexOf(limit))]!

export const SHARE_LABELS: Record<Share, string> = { private: '只有我', members: '登录后可看', public: '任何人可看' }
