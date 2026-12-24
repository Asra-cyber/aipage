/** 接口错误。code 是稳定约定，命令行据此决定退出码 */
export class ApiError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 413
  readonly code: string
  readonly hint: string | undefined
  /** 随错误一起返回的数据 */
  readonly detail: object | undefined
  constructor(status: ApiError['status'], code: string, message: string, hint?: string, detail?: object) {
    super(message)
    this.status = status
    this.code = code
    this.hint = hint
    this.detail = detail
  }
}
