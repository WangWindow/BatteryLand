import type { Database } from "bun:sqlite"
import Ajv from "ajv"
import { Hono } from "hono"
import { type Rename, type RestoreSelection, renameSchema, restoreSelectionSchema } from "../../contracts/http/datasets"
import { type ExportOptions, exportSchema, modelDownloadName } from "../../contracts/http/models"
import { resourceName } from "../data/datasets"
import { UserError } from "../errors"
import { modelRemoval, weightRemoval } from "../experiments/removal"
import { body } from "../input"
import type { SystemLog } from "../logs"
import type { Scheduler } from "../runs/scheduler"
import type { ComputeEnvironment } from "../runtime/environments"
import { artifactResponse } from "../storage/artifacts"
import { reclaim } from "../storage/removal"
import { assetFile, getModel, listModels } from "./catalog"
import { trainedModels } from "./checkpoints"
import { weightFile } from "./imported"
import { modelImports } from "./uploads"

const ajv = new Ajv()
const validRename = ajv.compile<Rename>(renameSchema)
const validRemoval = ajv.compile<RestoreSelection>(restoreSelectionSchema)
const validExport = ajv.compile<ExportOptions>(exportSchema)

export function modelRoutes(
  db: Database,
  dataDir: string,
  scheduler: Scheduler,
  logs: SystemLog,
  env: ComputeEnvironment,
) {
  const api = new Hono()
  api.route("/model-imports", modelImports(db, dataDir, env, logs))
  api.get("/weights/:id/usage", (c) => c.json(weightRemoval(db, c.req.param("id")).preview))
  api.get("/weights/:id/files/:file", async (c) => {
    const name = c.req.param("file")
    const file = await weightFile(db, dataDir, c.req.param("id"), name)
    return artifactResponse(file, name, c.req.query("preview") === "1")
  })
  api.patch("/weights/:id", async (c) => {
    const input = await body(c, validRename)
    const name = resourceName(input.name)
    if (
      !db.run("UPDATE imported_weights SET name=? WHERE id=? AND name=?", [name, c.req.param("id"), input.previous])
        .changes
    )
      throw new UserError("权重已删除或已改名，请刷新后重试。", 409)
    logs.write("operation", "info", `权重已改名为「${name}」。`, { action: "update", target: name })
    return c.body(null, 204)
  })
  api.delete("/weights/:id", async (c) => {
    const id = c.req.param("id")
    const { key } = await body(c, validRemoval)
    const target = db.transaction(() => weightRemoval(db, id).remove(key))()
    logs.write("operation", "info", `删除权重「${target}」。`, { action: "delete", target })
    return c.json({ cleaned: await reclaim(db, dataDir, logs, { kind: "model", id }) })
  })
  api.get("/weights", async (c) => c.json(await trainedModels(db, dataDir)))
  api.get("/models", (c) => c.json(listModels(db)))
  api.get("/models/:id/usage", (c) => c.json(modelRemoval(db, c.req.param("id")).preview))
  api.patch("/models/:id", async (c) => {
    const id = c.req.param("id")
    const { name, previous } = await body(c, validRename)
    if (!db.run("UPDATE model_assets SET name=? WHERE id=? AND name=?", [resourceName(name), id, previous]).changes)
      throw new UserError("模型已删除或已改名，请刷新后重试。", 409)
    logs.write("operation", "info", `模型已改名为「${name}」。`, { action: "update", target: name })
    return c.body(null, 204)
  })
  api.delete("/models/:id", async (c) => {
    const id = c.req.param("id")
    const { key } = await body(c, validRemoval)
    const target = db.transaction(() => modelRemoval(db, id).remove(key))()
    logs.write("operation", "info", `删除模型「${target}」。`, {
      action: "delete",
      target,
    })
    return c.json({ cleaned: await reclaim(db, dataDir, logs, { kind: "model", id }) })
  })
  api.post("/:source{runs|weights}/:id/export", async (c) => {
    const result = await scheduler.exportModel(c.req.param("id"), await body(c, validExport))
    logs.write("operation", "info", "请求导出 ONNX 推理包。", { action: "export", target: result.displayName })
    return c.json(result, 202)
  })
  api.post("/models/:id/cancel", async (c) => c.json(await scheduler.cancelModel(c.req.param("id"))))
  api.get("/models/:id/files/:file", async (c) => {
    const asset = getModel(db, c.req.param("id"))
    const name = c.req.param("file")
    const file = await assetFile(dataDir, asset, name)
    return artifactResponse(file, modelDownloadName(asset, name), c.req.query("preview") === "1")
  })
  return api
}
