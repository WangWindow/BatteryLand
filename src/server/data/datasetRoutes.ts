import type { Database } from "bun:sqlite"
import Ajv from "ajv"
import { Hono } from "hono"
import {
  noteSchema,
  type Rename,
  type RestoreSelection,
  type RestoreSource,
  renameSchema,
  restoreSelectionSchema,
  restoreSourceSchema,
  type SaveDataset,
  type SaveSplit,
  type SplitParameters,
  saveDatasetSchema,
  saveSplitSchema,
  splitSchema,
  type UpdateDatasetNote,
  type UpdateSplit,
  updateSplitSchema,
} from "../../contracts/http/datasets"
import { type CreateMerge, createMergeSchema, type MergeRequest, mergeSchema } from "../../contracts/http/merge"
import {
  type CreateImport,
  createImportSchema,
  type ImportRequest,
  importSchema,
} from "../../contracts/http/splitImport"
import { body, maxInputBytes } from "../input"
import type { SystemLog } from "../logs"
import { datasetAttributes, updateNote } from "./datasetAttributes"
import { getDataset, listDatasets, readMembers, renameDataset, restoreSelection, saveDataset } from "./datasets"
import { createMerge, mergeOptions, previewMerge } from "./merge"
import { partition } from "./partitions"
import { dataRemoval } from "./removal"
import { createImport, previewImport } from "./splitImport"
import { readSplit, renameSplit, saveSplit, updateSplit } from "./splits"

const ajv = new Ajv()
const validNote = ajv.compile<UpdateDatasetNote>(noteSchema)
const validImport = ajv.compile<ImportRequest>(importSchema)
const validImportCreate = ajv.compile<CreateImport>(createImportSchema)
const validSource = ajv.compile<RestoreSource>(restoreSourceSchema)
const validMerge = ajv.compile<MergeRequest>(mergeSchema)
const validCreate = ajv.compile<CreateMerge>(createMergeSchema)
const validRename = ajv.compile<Rename>(renameSchema)
const validUpdate = ajv.compile<UpdateSplit>(updateSplitSchema)
const validDataset = ajv.compile<SaveDataset>(saveDatasetSchema)
const validRestore = ajv.compile<RestoreSelection>(restoreSelectionSchema)
const validPreview = ajv.compile<SplitParameters>(splitSchema)
const validSplit = ajv.compile<SaveSplit>(saveSplitSchema)

export function datasetRoutes(db: Database, logs: SystemLog) {
  const api = new Hono()
  api.get("/", (c) => c.json(listDatasets(db)))
  api.post("/", async (c) => {
    const input = await body(c, validDataset)
    const saved = saveDataset(db, input)
    logs.write(
      "library",
      "info",
      `${saved.reused ? "复用" : "保存"}数据版本 ${saved.version}（${saved.id.slice(0, 8)}）。`,
      { action: saved.reused ? "restore" : "create", target: input.name ?? `数据版本 ${saved.version}` },
    )
    return c.json(saved, saved.reused ? 200 : 201)
  })
  api.post("/import/preview", async (c) => {
    const input = await body(c, validImport, maxInputBytes)
    const preview = previewImport(db, input)
    // 清单没能全部匹配时留下原因，排查时不必再复现
    if (preview.issues.length || preview.blockers.length) {
      const reasons = new Map<string, number>()
      for (const issue of preview.issues) reasons.set(issue.reason, (reasons.get(issue.reason) ?? 0) + 1)
      const summary = [...reasons].map(([reason, count]) => `${reason} ${count} 项`).join("，")
      logs.write(
        "library",
        "warn",
        `核对划分清单：共 ${input.entries.length} 项，${summary || "划分不完整"}${preview.blockers.length ? `；${preview.blockers.join(" ")}` : ""}。`,
        { action: "import", target: "划分清单" },
      )
    }
    return c.json(preview)
  })
  api.post("/import", async (c) => {
    const input = await body(c, validImportCreate, maxInputBytes)
    const created = createImport(db, input)
    logs.write(
      "library",
      "info",
      `导入 ${input.entries.length} 项，生成数据版本 ${created.version.slice(0, 8)} 与划分 ${created.split.slice(0, 8)}。`,
      { action: "import", target: input.name },
    )
    return c.json(created, 201)
  })
  api.get("/merge", (c) => c.json(mergeOptions(db)))
  api.post("/merge/preview", async (c) => c.json(previewMerge(db, (await body(c, validMerge)).ids)))
  api.post("/merge", async (c) => {
    const input = await body(c, validCreate)
    const created = createMerge(db, input)
    logs.write(
      "library",
      "info",
      `合并 ${input.ids.length} 个划分，生成数据版本 ${created.version.slice(0, 8)} 与划分 ${created.split.slice(0, 8)}。`,
      { action: "create", target: input.name },
    )
    return c.json(created, 201)
  })
  api.get("/:id", (c) => c.json(getDataset(db, c.req.param("id"))))
  api.patch("/:id", async (c) => {
    const id = c.req.param("id")
    const input = await body(c, validRename)
    renameDataset(db, id, input)
    logs.write("library", "info", `已重命名数据集（版本 ${id.slice(0, 8)}）。`, {
      action: "update",
      target: input.name,
    })
    return c.body(null, 204)
  })
  api.get("/:id/attributes", (c) => c.json(datasetAttributes(db, c.req.param("id"))))
  api.put("/:id/note", async (c) => {
    const id = c.req.param("id")
    updateNote(db, id, await body(c, validNote))
    logs.write("library", "info", `更新数据集备注（版本 ${id.slice(0, 8)}）。`, {
      action: "update",
      target: `数据版本 ${id.slice(0, 8)}`,
    })
    return c.body(null, 204)
  })
  api.get("/:id/usage", (c) => c.json(dataRemoval(db, { version: c.req.param("id") }).preview))
  api.get("/groups/:id/usage", (c) => c.json(dataRemoval(db, { dataset: c.req.param("id") }).preview))
  api.delete("/groups/:id", async (c) => {
    const dataset = c.req.param("id")
    const { key } = await body(c, validRestore)
    db.transaction(() => dataRemoval(db, { dataset }).remove(key))()
    logs.write("library", "info", `已删除数据集 ${dataset.slice(0, 8)} 及其版本和划分。`, {
      action: "delete",
      target: `数据集 ${dataset.slice(0, 8)}`,
    })
    return c.body(null, 204)
  })
  api.delete("/:id", async (c) => {
    const id = c.req.param("id")
    const { key } = await body(c, validRestore)
    db.transaction(() => dataRemoval(db, { version: id }).remove(key))()
    logs.write("library", "info", `已删除数据集版本 ${id.slice(0, 8)}。`, {
      action: "delete",
      target: `数据版本 ${id.slice(0, 8)}`,
    })
    return c.body(null, 204)
  })
  api.post("/:id/selection", async (c) => {
    const { key, sourceId } = await body(c, validSource)
    const result = restoreSelection(db, c.req.param("id"), key, sourceId)
    logs.write("library", "info", `按数据集版本 ${c.req.param("id").slice(0, 8)} 恢复选择。`, {
      action: "restore",
      target: "电池选择",
    })
    return c.json(result)
  })
  api.post("/:id/partition", async (c) => {
    const parameters = await body(c, validPreview, maxInputBytes)
    const id = c.req.param("id")
    return c.json(partition(id, readMembers(db, id), parameters))
  })
  api.post("/:id/splits", async (c) => {
    const input = await body(c, validSplit, maxInputBytes)
    const saved = saveSplit(db, c.req.param("id"), input)
    logs.write(
      "library",
      "info",
      `${saved.reused ? "复用" : "保存"}划分 ${saved.version}（${saved.id.slice(0, 8)}），数据版本 ${c.req.param("id").slice(0, 8)}。`,
      { action: saved.reused ? "restore" : "create", target: input.name ?? `划分 ${saved.version}` },
    )
    return c.json(saved, saved.reused ? 200 : 201)
  })
  api.get("/:id/splits/:splitId", (c) => c.json(readSplit(db, c.req.param("id"), c.req.param("splitId"))))
  api.put("/:id/splits/:splitId", async (c) => {
    const { id, splitId } = c.req.param()
    const input = await body(c, validUpdate, maxInputBytes)
    const saved = updateSplit(db, id, splitId, input)
    logs.write("library", "info", `更新划分 ${saved.version}（${splitId.slice(0, 8)}）。`, {
      action: "update",
      target: input.name ?? `划分 ${saved.version}`,
    })
    return c.json(saved)
  })
  api.patch("/:id/splits/:splitId", async (c) => {
    const { id, splitId } = c.req.param()
    const input = await body(c, validRename)
    renameSplit(db, id, splitId, input)
    logs.write("library", "info", `已重命名划分 ${splitId.slice(0, 8)}。`, { action: "update", target: input.name })
    return c.body(null, 204)
  })
  api.get("/:id/splits/:splitId/usage", (c) =>
    c.json(dataRemoval(db, { version: c.req.param("id"), split: c.req.param("splitId") }).preview),
  )
  api.delete("/:id/splits/:splitId", async (c) => {
    const { id, splitId } = c.req.param()
    const { key } = await body(c, validRestore)
    db.transaction(() => dataRemoval(db, { version: id, split: splitId }).remove(key))()
    logs.write("library", "info", `已删除划分 ${splitId.slice(0, 8)}。`, {
      action: "delete",
      target: `划分 ${splitId.slice(0, 8)}`,
    })
    return c.body(null, 204)
  })
  return api
}
