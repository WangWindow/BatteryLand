import type { Database } from "bun:sqlite"
import { appendFile, mkdir } from "node:fs/promises"
import { join } from "node:path"
import Ajv from "ajv"
import { Hono } from "hono"
import { type ImportPlan, importFiles, importIssue, modelImportSchema } from "../../contracts/http/modelImports"
import { uploadChunkBytes } from "../../contracts/http/uploads"
import { resourceName } from "../data/datasets"
import { UserError } from "../errors"
import { body } from "../input"
import type { SystemLog } from "../logs"
import type { ComputeEnvironment } from "../runtime/environments"
import { availableBytes } from "../storage/paths"
import { reclaim } from "../storage/removal"
import { assetPath } from "./catalog"
import { registerModel } from "./imports"

const valid = new Ajv().compile<ImportPlan>(modelImportSchema)
interface Session {
  id: string
  plan: ImportPlan
  index: number
  offset: number
  stop: AbortController
  busy: boolean
  timer?: ReturnType<typeof setTimeout>
}

/** Single-user upload. Each chunk is accepted exactly once and each path is server-assigned. */
export function modelImports(db: Database, dataDir: string, env: ComputeEnvironment, logs: SystemLog) {
  const api = new Hono()
  let active: Session | undefined

  async function release(session: Session) {
    if (active !== session) return
    active = undefined
    clearTimeout(session.timer)
    // A completed registration clears the marker atomically. Startup reclaims interrupted sessions.
    if (db.query("SELECT 1 FROM pending_removals WHERE kind='model' AND id=?").get(session.id))
      await reclaim(db, dataDir, logs, { kind: "model", id: session.id })
  }

  function idle(session: Session) {
    session.busy = false
    session.timer = setTimeout(() => void release(session), 15 * 60_000)
    session.timer.unref()
  }

  function acquire(id: string) {
    if (!active || active.id !== id) throw new UserError("导入已过期，请重新选择文件。", 404)
    if (active.busy) throw new UserError("文件仍在处理中。", 409)
    clearTimeout(active.timer)
    active.busy = true
    return active
  }

  api.post("/", async (c) => {
    const plan = await body(c, valid)
    const issue = importIssue(plan)
    if (issue) throw new UserError(issue, 422)
    if (plan.name) plan.name = resourceName(plan.name)
    env.requireSelected()
    const bytes = plan.files.reduce((sum, file) => sum + file.bytes, 0)
    if (bytes > (await availableBytes(dataDir))) throw new UserError("模型存储空间不足。", 507)
    if (active) throw new UserError("已有模型正在导入，请稍后再试。", 409)
    const id = crypto.randomUUID()
    const dir = assetPath(dataDir, id)
    const session: Session = { id, plan, index: 0, offset: 0, busy: true, stop: new AbortController() }
    db.run("INSERT INTO pending_removals(kind,id) VALUES('model',?)", [id])
    active = session
    try {
      await mkdir(dir, { mode: 0o700 })
      if (plan.files.some((f) => f.role === "weights")) await mkdir(join(dir, "checkpoint"), { mode: 0o700 })
      c.req.raw.signal.throwIfAborted()
      idle(session)
      return c.json({ id }, 201)
    } catch (error) {
      await release(session)
      throw error
    }
  })

  api.put("/:id/:index", async (c) => {
    const s = acquire(c.req.param("id"))
    try {
      const file = s.plan.files[s.index]
      if (!file || c.req.param("index") !== String(s.index) || c.req.query("offset") !== String(s.offset))
        throw new UserError("文件上传顺序发生变化，请重新导入。", 409)
      const bytes = new Uint8Array(await c.req.arrayBuffer())
      if (bytes.byteLength !== Math.min(file.bytes - s.offset, uploadChunkBytes))
        throw new UserError("分块长度与文件大小不符。", 422)
      const path = join(assetPath(dataDir, s.id), importFiles[file.role])
      await appendFile(path, bytes, { flag: s.offset ? "a" : "wx", mode: 0o600 })
      s.stop.signal.throwIfAborted()
      s.offset += bytes.byteLength
      if (s.offset === file.bytes) {
        s.index++
        s.offset = 0
      }
      idle(s)
      return c.body(null, 204)
    } catch (error) {
      await release(s)
      throw error
    }
  })

  api.post("/:id/verify", async (c) => {
    const s = acquire(c.req.param("id"))
    try {
      if (s.index !== s.plan.files.length) throw new UserError("还有文件没有上传完成。", 409)
      const signal = AbortSignal.any([s.stop.signal, c.req.raw.signal])
      const result = await env.use(signal, () => registerModel(db, dataDir, env, s.id, s.plan, signal), "stdlib")
      logs.write("operation", "info", `${result.reused ? "复用" : "导入"}模型「${result.name}」。`, {
        action: "create",
        target: result.name,
      })
      return c.json(result, result.reused ? 200 : 201)
    } finally {
      await release(s)
    }
  })

  api.delete("/:id", async (c) => {
    if (active?.id === c.req.param("id")) {
      active.stop.abort()
      if (!active.busy) await release(active)
    }
    return c.body(null, 204)
  })
  return api
}
