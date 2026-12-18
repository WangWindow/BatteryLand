import type { Purpose } from "../contracts/http/environments"

/** Only messages from this error type are suitable for display or export. */
export class UserError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 413 | 422 | 429 | 503 | 507 = 400,
  ) {
    super(message)
  }
}

export class EnvironmentError extends UserError {
  constructor(
    readonly purpose: Purpose,
    message: string,
    status: UserError["status"] = 409,
  ) {
    super(message, status)
  }
}

export class ExpiredPreview extends UserError {
  constructor(message = "此电芯的预览已过期。请重新读取并核对原文件。") {
    super(message, 409)
  }
}

/** A broken Parquet snapshot can be rebuilt. Transient reader failures must keep good data. */
export class InvalidCacheError extends ExpiredPreview {
  constructor() {
    super("信号缓存不完整，请重新读取电芯以重建缓存。")
  }
}
