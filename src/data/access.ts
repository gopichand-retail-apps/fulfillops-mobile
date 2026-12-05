export class ApiError extends Error {
  readonly code: string
  readonly status: number
  constructor(code: string, status = 0) {
    super(code)
    this.code = code
    this.status = status
  }
}

export function accessFailure(error: unknown) {
  if (!(error instanceof ApiError)) return
  if (error.status === 401) return "session"
  if (error.status === 404 && error.code === "SCOPE_UNAVAILABLE") return "site"
  if (error.status === 404 && error.code === "WORK_UNAVAILABLE") return "work"
  if (error.status === 403 && ["FORBIDDEN", "GRANT_CHANGED"].includes(error.code)) return "grant"
  if (
    (error.status === 403 && error.code === "CLAIM_NOT_OWNED") ||
    (error.status === 404 &&
      ["LINE_UNAVAILABLE", "SHORTAGE_UNAVAILABLE", "PACKAGE_UNAVAILABLE"].includes(error.code))
  )
    return "action"
}

export function accessDenied(error: unknown): error is ApiError {
  const failure = accessFailure(error)
  return failure === "session" || failure === "site" || failure === "grant"
}
