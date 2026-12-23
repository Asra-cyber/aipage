/** 接口错误。code 是稳定约定，命令行据此决定退出码 */
export class ApiError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 413
  readonly code: string
  readonly hint: string | undefined
  constructor(status: ApiError['status'], code: string, message: string, hint?: string) {
    super(message)
    this.status = status
    this.code = code
    this.hint = hint
  }
}
