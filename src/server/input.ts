import type { ValidateFunction } from "ajv"
import type { Context } from "hono"
import { UserError } from "./errors"

export const maxInputBytes = 8 * 1024 * 1024

/** Large payloads are reserved for explicit per-file assignments. */
export async function body<T>(context: Context, validate: ValidateFunction<T>, limit = 16 * 1024): Promise<T> {
  if (Number(context.req.header("content-length")) > limit) throw new UserError("请求内容过大。", 413)
  const bytes = await context.req.arrayBuffer()
  if (bytes.byteLength > limit) throw new UserError("请求内容过大。", 413)
  let input: unknown
  try {
    input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  } catch {
    throw new UserError("请求需要使用有效的 UTF-8 JSON。")
  }
  if (!validate(input)) throw new UserError("请求内容不符合格式，请检查输入。")
  return input
}
