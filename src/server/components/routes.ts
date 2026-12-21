import type { Database } from "bun:sqlite"
import Ajv from "ajv"
import { Hono } from "hono"
import { type PlatformCatalog, platformDefinitions } from "../../contracts/compute/components/catalog"
import {
  bindingKey,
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
import { syncPlatform } from "./builtins"
import { componentDetail, register, registry, setState, syncUploaded } from "./catalog"

const ajv = new Ajv()
const validUpload = ajv.compile<UploadComponent>(uploadComponentSchema)
const validState = ajv.compile<SetComponentState>(setComponentStateSchema)

/** The inspector never imports the uploaded module or the installed training components. */
async function inspect(env: ComputeEnvironment, signal: AbortSignal, source?: string) {
  const scanning = source === undefined
  const bytes = new TextEncoder().encode(source ?? "")
  if (bytes.length > maxSourceBytes || source?.includes("\0"))
    throw new UserError("请上传 256 KiB 以内的 UTF-8 Python 源码。")
  const [exit, output, error] = await env.use(
    signal,
    async () => {
      const command = env.catalogCommand(...(scanning ? ["index", "--source"] : ["inspect", "-"]))
      const child = Bun.spawn({
        ...command,
        stdin: scanning ? "ignore" : bytes,
        stderr: "pipe",
        timeout: scanning ? 30_000 : 6500,
        signal: AbortSignal.any([signal, command.signal]),
      })
      return Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    },
    "stdlib",
  )
  if (exit !== 0) {
    const detail = error.trim().split("\n").at(-1)
    if (detail?.startsWith("{")) {
      const message = JSON.parse(detail).error?.message
      if (typeof message === "string") throw new UserError(message, 422)
    }
    throw new UserError("DeepPlatform 未能解析组件源码，请检查 Python 环境和语法复杂度。", 422)
  }
  const catalog: PlatformCatalog = JSON.parse(output)
  if (catalog.schema_version !== 1 || !Array.isArray(catalog.scopes))
    throw new UserError("不支持此版本的 DeepPlatform 组件清单，请检查安装目录。", 422)
  return catalog
}

export function componentRoutes(db: Database, env: ComputeEnvironment, logs: SystemLog, buildId: string) {
  const api = new Hono()
  api.get("/", (c) => c.json(registry(db)))
  api.get("/:scope/:type", (c) =>
    c.json(componentDetail(db, bindingKey(c.req.param("scope"), c.req.param("type")), c.req.query("digest"))),
  )
  api.post("/sync", async (c) => {
    const catalog = await inspect(env, c.req.raw.signal)
    const missing = await syncUploaded(db, async (source) =>
      platformDefinitions(await inspect(env, c.req.raw.signal, source)),
    )
    const count = syncPlatform(db, buildId, catalog)
    logs.write("operation", "info", `同步 DeepPlatform 组件目录，共 ${count} 个注册项。`, {
      action: "update",
      target: "DeepPlatform",
    })
    return c.json({ count, missing })
  })
  api.post("/inspect", async (c) => {
    const input = await body(c, validUpload, maxSourceBytes * 3)
    return c.json(platformDefinitions(await inspect(env, c.req.raw.signal, input.source)))
  })
  api.post("/", async (c) => {
    const input = await body(c, validUpload, maxSourceBytes * 3)
    if (!/^[^/\\\p{Cc}]+\.py$/iu.test(input.filename)) throw new UserError("请提供单个 .py 文件。")
    const info = platformDefinitions(await inspect(env, c.req.raw.signal, input.source))
    const saved = db.transaction(() => register(db, info, input))()
    logs.write(
      "operation",
      "info",
      `${input.key ? "更新" : "上传"}组件 ${info.map((entry) => `${entry.scope}/${entry.type}`).join("、")}。`,
      { action: input.key ? "update" : "import", target: saved.type },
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
