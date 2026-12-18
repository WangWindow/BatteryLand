import type { Database } from "bun:sqlite"
import Ajv from "ajv"
import { Hono } from "hono"
import {
  bindingKey,
  type Declaration,
  maxSourceBytes,
  type SetComponentState,
  setComponentStateSchema,
  type UploadComponent,
  uploadComponentSchema,
} from "../../contracts/http/components"
import { UserError } from "../errors"
import { body } from "../input"
import type { SystemLog } from "../logs"
import type { ComputeEnvironment } from "../runtime/environments"
import { componentDetail, register, registry, setState } from "./catalog"

const ajv = new Ajv()
const validUpload = ajv.compile<UploadComponent>(uploadComponentSchema)
const validState = ajv.compile<SetComponentState>(setComponentStateSchema)

/** Parse syntax in the reader environment. Do not import the proposed module to discover its fields. */
async function describe(env: ComputeEnvironment, source: string, signal: AbortSignal) {
  const bytes = new TextEncoder().encode(source)
  if (bytes.length > maxSourceBytes || source.includes("\0"))
    throw new UserError("请上传 256 KiB 以内的 UTF-8 Python 源码。")
  const [exit, output] = await env.use(signal, async () => {
    const command = env.command("describe")
    const child = Bun.spawn({
      ...command,
      stdin: bytes,
      timeout: 6500,
      signal: AbortSignal.any([signal, command.signal]),
    })
    return Promise.all([child.exited, new Response(child.stdout).text()])
  })
  if (exit !== 0 || output.length > 196608)
    throw new UserError("未能解析组件源码，请检查 Python 环境和语法复杂度。", 422)
  const result = JSON.parse(output) as Declaration | { error: string }
  if ("error" in result) throw new UserError(result.error, 422)
  return result
}

export function componentRoutes(db: Database, env: ComputeEnvironment, logs: SystemLog) {
  const api = new Hono()
  api.get("/", (c) => c.json(registry(db)))
  api.get("/:scope/:type", (c) =>
    c.json(componentDetail(db, bindingKey(c.req.param("scope"), c.req.param("type")), c.req.query("digest"))),
  )
  api.post("/", async (c) => {
    const input = await body(c, validUpload, maxSourceBytes * 3)
    if (!/^[^/\\\p{Cc}]+\.py$/iu.test(input.filename)) throw new UserError("请提供单个 .py 文件。")
    const info = await describe(env, input.source, c.req.raw.signal)
    const saved = db.transaction(() => register(db, info, input))()
    logs.write(
      "operation",
      "info",
      `${input.key ? "更新" : "上传"}组件 ${info.scope}/${info.type} · ${saved.digest.slice(0, 12)}。`,
      { action: input.key ? "update" : "import", target: info.type },
    )
    return c.json(saved, input.key ? 200 : 201)
  })
  api.put("/:scope/:type", async (c) => {
    const { key, state } = await body(c, validState)
    const binding = bindingKey(c.req.param("scope"), c.req.param("type"))
    const saved = db.transaction(() => setState(db, binding, key, state))()
    logs.write(
      "operation",
      "info",
      `组件 ${binding} 已${state === "enabled" ? "启用" : state === "deleted" ? "删除" : "停用"}。`,
      { action: state === "deleted" ? "delete" : state === "enabled" ? "restore" : "update", target: saved.type },
    )
    return c.json(saved)
  })
  return api
}
