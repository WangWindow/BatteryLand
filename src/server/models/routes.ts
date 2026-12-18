import type { Database } from "bun:sqlite"
import Ajv from "ajv"
import { Hono } from "hono"
import { type Rename, type RestoreSelection, renameSchema, restoreSelectionSchema } from "../../contracts/http/datasets"
import { type ExportOptions, exportSchema, maxModelBytes } from "../../contracts/http/models"
import {
  type UpdateWeight,
  type UploadWeight,
  updateWeightSchema,
  uploadWeightSchema,
} from "../../contracts/http/weights"
import { resourceName } from "../data/datasets"
import { UserError } from "../errors"
import { modelRemoval } from "../experiments/removal"
import { body } from "../input"
import type { SystemLog } from "../logs"
import type { Scheduler } from "../runs/scheduler"
import { reclaim } from "../storage/removal"
import { assetFile, getModel, listModels } from "./catalog"
import { trainedModels } from "./checkpoints"
import { editWeight, references, registeredWeight, removeWeight } from "./weightCatalog"
import { originalWeight } from "./weightLibrary"

const ajv = new Ajv()
const validRename = ajv.compile<Rename>(renameSchema)
const validRemoval = ajv.compile<RestoreSelection>(restoreSelectionSchema)
const validUpload = ajv.compile<UploadWeight>(uploadWeightSchema)
const validEdit = ajv.compile<UpdateWeight>(updateWeightSchema)
const validExport = ajv.compile<ExportOptions>(exportSchema)

export function modelRoutes(db: Database, dataDir: string, scheduler: Scheduler, logs: SystemLog) {
  const api = new Hono()
  api.get("/weights", (c) => c.json(trainedModels(db, undefined, false, true)))
  api.post("/weights", async (c) => {
    if (
      !c.req.header("content-type")?.startsWith("multipart/form-data") ||
      c.req.header("x-batteryland-trusted") !== "yes"
    )
      throw new UserError("请核对上传的权重来源。")
    const form = await c.req.formData().catch(() => null)
    const file = form?.get("file"),
      spec = form?.get("spec")
    if (!(file instanceof File) || typeof spec !== "string" || spec.length > 16384)
      throw new UserError("请选择权重文件并指定网络结构。")
    let input: unknown
    try {
      input = JSON.parse(spec)
    } catch {
      throw new UserError("权重配置 JSON 无效。")
    }
    if (!validUpload(input)) throw new UserError("权重名称、网络参数或标签缩放设置无效。")
    const result = await scheduler.uploadWeight(input, file)
    logs.write("operation", "info", "上传权重并提交 CUDA 校验。", { action: "import", target: input.name })
    return c.json(result, 202)
  })
  api.get("/weights/:id/usage", (c) => c.json(references(db, c.req.param("id"))))
  api.post("/weights/:id/cancel", (c) => c.json(scheduler.cancelWeight(c.req.param("id"))))
  api.get("/weights/:id/file", async (c) => {
    const weight = registeredWeight(db, c.req.param("id"))
    const file = await originalWeight(dataDir, weight)
    return new Response(file, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(weight.external.file)}`,
      },
    })
  })
  api.patch("/weights/:id", async (c) => {
    const id = c.req.param("id")
    editWeight(db, id, await body(c, validEdit))
    logs.write("operation", "info", `已编辑权重 ${id.slice(0, 8)}。`, {
      action: "update",
      target: `权重 ${id.slice(0, 8)}`,
    })
    return c.body(null, 204)
  })
  api.delete("/weights/:id", async (c) => {
    const id = c.req.param("id")
    const { key } = await body(c, validRemoval)
    db.transaction(() => removeWeight(db, id, key))()
    logs.write("operation", "info", `已删除权重 ${id.slice(0, 8)}。`, {
      action: "delete",
      target: `权重 ${id.slice(0, 8)}`,
    })
    return c.json({ cleaned: await reclaim(db, dataDir, logs, { kind: "weight", id }) })
  })
  api.get("/models", (c) => c.json(listModels(db)))
  api.get("/models/:id/usage", (c) => c.json(modelRemoval(db, c.req.param("id")).preview))
  api.patch("/models/:id", async (c) => {
    const id = c.req.param("id")
    const { name, previous } = await body(c, validRename)
    if (!db.run("UPDATE model_assets SET name=? WHERE id=? AND name=?", [resourceName(name), id, previous]).changes)
      throw new UserError("模型已删除或已改名，请刷新后重试。", 409)
    logs.write("operation", "info", `已重命名模型 ${id.slice(0, 8)}。`, { action: "update", target: name })
    return c.body(null, 204)
  })
  api.delete("/models/:id", async (c) => {
    const id = c.req.param("id")
    const { key } = await body(c, validRemoval)
    db.transaction(() => modelRemoval(db, id).remove(key))()
    logs.write("operation", "info", `删除模型 ${id.slice(0, 8)}。`, {
      action: "delete",
      target: `模型 ${id.slice(0, 8)}`,
    })
    return c.json({ cleaned: await reclaim(db, dataDir, logs, { kind: "model", id }) })
  })
  api.post("/runs/:id/export", async (c) => {
    const result = await scheduler.exportModel(c.req.param("id"), await body(c, validExport))
    logs.write("operation", "info", "请求导出 ONNX 推理包。", { action: "export", target: result.name })
    return c.json(result, 202)
  })
  api.post("/models", async (c) => {
    const name = c.req.query("name")
    if (
      !name ||
      c.req.header("content-type") !== "application/octet-stream" ||
      c.req.header("x-batteryland-trusted") !== "yes"
    )
      throw new UserError("请核对模型来源并选择单个 ONNX 文件。")
    if (Number(c.req.header("content-length")) > maxModelBytes) throw new UserError("ONNX 文件上限为 32 MiB。", 413)
    const result = await scheduler.uploadModel(name, await c.req.arrayBuffer())
    logs.write("operation", "info", "上传 ONNX 模型并提交结构校验。", { action: "import", target: name })
    return c.json(result, 202)
  })
  api.post("/models/:id/cancel", async (c) => c.json(await scheduler.cancelModel(c.req.param("id"))))
  api.get("/models/:id/files/:file", async (c) => {
    const asset = getModel(db, c.req.param("id"))
    const name = c.req.param("file")
    const file = await assetFile(dataDir, asset, name)
    return new Response(file, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="BatteryLand-${asset.runNumber ? `R${asset.runNumber}-${asset.checkpoint?.split(".")[0]}-${asset.precision}` : asset.id.slice(0, 8)}-${name}"`,
      },
    })
  })
  return api
}
