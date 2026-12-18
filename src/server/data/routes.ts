import type { Database } from "bun:sqlite"
import Ajv from "ajv"
import { Hono } from "hono"
import {
  type BulkSelection,
  bulkSelectionSchema,
  defaultQuery,
  type FileQuery,
  fileQuerySchema,
  type InspectionRequest,
  inspectionSchema,
  type Library,
  type Registration,
  registerSchema,
  type Selection,
  selectionSchema,
} from "../../contracts/http/data"
import { type IncrementalQuery, incrementalQuerySchema } from "../../contracts/http/incremental"
import { type TrajectoryRequest, trajectoriesSchema } from "../../contracts/http/observations"
import { type PreviewRequest, previewSchema, type WindowQuery, windowQuerySchema } from "../../contracts/http/signals"
import { type UploadPlan, uploadChunkBytes, uploadSchema } from "../../contracts/http/uploads"
import type { Config } from "../config"
import { UserError } from "../errors"
import { body, maxInputBytes } from "../input"
import type { SystemLog } from "../logs"
import {
  analyzedCells,
  bulkSelection,
  cart,
  selection as currentSelection,
  indexedFile,
  listFiles,
  updateSelection,
} from "./files"
import type { Inspections } from "./inspections"
import { trajectories } from "./observations"
import { matchedSources, readCatalog } from "./overview"
import type { Signals } from "./signals"
import type { Sources } from "./sources"
import type { Uploads } from "./uploads"

const ajv = new Ajv()
const validateRegistration = ajv.compile<Registration>(registerSchema)
const validateSelection = ajv.compile<Selection>(selectionSchema)
const validateQuery = ajv.compile<FileQuery>(fileQuerySchema)
const validatePreview = ajv.compile<PreviewRequest>(previewSchema)
const validateIncremental = ajv.compile<IncrementalQuery>(incrementalQuerySchema)
const validateWindow = ajv.compile<WindowQuery>(windowQuerySchema)
const validateInspection = ajv.compile<InspectionRequest>(inspectionSchema)
const validateUpload = ajv.compile<UploadPlan>(uploadSchema)
const validateBulk = ajv.compile<BulkSelection>(bulkSelectionSchema)
const validateTrajectories = ajv.compile<TrajectoryRequest>(trajectoriesSchema)

function fileQuery(values: Record<string, string | undefined>): FileQuery {
  const options = { ...defaultQuery, ...values, page: Number(values.page ?? 1) }
  if (!validateQuery(options)) throw new UserError("筛选条件或页码无效。")
  return options
}

export interface DataServices {
  logs: SystemLog
  sources: Sources
  uploads: Uploads
  inspections: Inspections
  signals: Signals
}

export function dataRoutes(
  db: Database,
  instance: string,
  config: Config,
  { sources, uploads, signals, inspections }: DataServices,
) {
  const api = new Hono()

  api.get("/uploads", async (c) => c.json(await uploads.status()))
  api.post("/uploads", async (c) => c.json(await uploads.start(await body(c, validateUpload, maxInputBytes)), 201))
  api.put("/uploads/:id/:index", async (c) => {
    const { id, index } = c.req.param()
    const offset = c.req.query("offset") ?? ""
    if (
      !/^\d+$/.test(index) ||
      !/^\d+$/.test(offset) ||
      Number(c.req.header("content-length")) > uploadChunkBytes ||
      c.req.header("content-type") !== "application/octet-stream"
    )
      throw new UserError("上传分块格式不正确。")
    await uploads.put(id, Number(index), Number(offset), await c.req.arrayBuffer())
    return c.body(null, 204)
  })
  api.post("/uploads/:id/finish", async (c) => c.json(await uploads.finish(c.req.param("id")), 201))
  api.delete("/uploads/:id", async (c) => {
    await uploads.cancel(c.req.param("id"))
    return c.body(null, 204)
  })

  api.delete("/compute/cache", async (c) => c.json(await signals.clearCache()))
  api.get("/compute", async (c) => c.json(await signals.status()))
  api.post("/compute/prepare", async (c) => c.json(await signals.status(true)))
  api.get("/sources/:id/catalog", (c) =>
    c.json(readCatalog(db, sources.get(c.req.param("id")).id, fileQuery(c.req.query()))),
  )
  api.get("/library/catalog", (c) => c.json(readCatalog(db, undefined, fileQuery(c.req.query()))))
  api.get("/library/cells", (c) => {
    const source = c.req.query("source")
    return c.json(analyzedCells(db, source ? sources.get(source).id : undefined, c.req.query("after")))
  })
  api.post("/library/trajectories", async (c) =>
    c.json(trajectories(db, await body(c, validateTrajectories, 32 * 1024))),
  )
  api.get("/library/matches", (c) => c.json(matchedSources(db, fileQuery(c.req.query()))))
  api.get("/sources/:id/selection/cart", (c) => c.json(cart(db, sources.get(c.req.param("id")).id)))
  api.get("/sources/:id/selection", (c) => c.json(currentSelection(db, sources.get(c.req.param("id")).id).summary))
  api.post("/sources/:id/selection/query", async (c) => {
    const input = await body(c, validateBulk)
    return c.json(bulkSelection(db, sources.get(c.req.param("id")).id, input))
  })
  api.get("/sources/:id/inspection-plan", (c) => {
    const source = sources.get(c.req.param("id"))
    return c.json(currentSelection(db, source.id, undefined, fileQuery(c.req.query())).summary)
  })
  api.get("/inspections", (c) => c.json(inspections.status()))
  api.post("/sources/:id/inspections", async (c) => {
    const input = await body(c, validateInspection)
    return c.json(inspections.start(sources.get(c.req.param("id")).id, input), 202)
  })
  api.post("/inspections/:id/pause", (c) => c.json(inspections.pause(c.req.param("id"), true)))
  api.post("/inspections/:id/resume", (c) => c.json(inspections.pause(c.req.param("id"), false)))
  api.delete("/inspections/:id", (c) => c.json(inspections.stop(c.req.param("id"))))

  api.get("/sources/:id/files/:fileId", (c) => c.json(indexedFile(db, c.req.param("id"), c.req.param("fileId"))))
  api.post("/sources/:id/files/:fileId/preview", async (c) => {
    const { expected } = await body(c, validatePreview)
    const cell = await signals.preview(c.req.param("id"), c.req.param("fileId"), expected)
    return expected && c.req.query("restore") === "1" ? c.body(null, 204) : c.json(cell)
  })

  api.get("/sources/:id/files/:fileId/incremental", async (c) => {
    const query: Record<string, unknown> = c.req.query()
    for (const key of ["cycle", "stepMV"]) {
      const value = query[key]
      if (typeof value === "string" && /^\d+$/.test(value)) query[key] = Number(value)
    }
    if (!validateIncremental(query) || (query.method === "binned" && query.stepMV !== 5))
      throw new UserError("增量容量查询参数无效。")
    return c.json(await signals.window(c.req.param("id"), c.req.param("fileId"), query, c.req.raw.signal))
  })
  api.get("/sources/:id/files/:fileId/window", async (c) => {
    const query: Record<string, unknown> = c.req.query()
    for (const key of ["cycle", "start", "end", "budget"]) {
      const value = query[key]
      if (typeof value === "string" && /^\d+$/.test(value)) query[key] = Number(value)
    }
    if (!validateWindow(query)) throw new UserError("信号查询参数无效。")
    return c.json(await signals.window(c.req.param("id"), c.req.param("fileId"), query, c.req.raw.signal))
  })

  api.get("/library", (c) =>
    c.json({
      instance,
      version: config.version,
      buildId: config.buildId,
      distribution: config.distribution,
      windows: process.platform === "win32",
      suggestedPath: config.suggestedPath,
      sources: sources.list(),
    } satisfies Library),
  )

  api.post("/sources", async (c) => {
    const registration = await body(c, validateRegistration)
    return c.json(await sources.index(registration.path), 201)
  })

  api.post("/sources/:id/refresh", async (c) => {
    const source = sources.get(c.req.param("id"))
    inspections.guard(source.id)
    return c.json(await sources.refresh(source.id))
  })

  api.delete("/sources/:id", async (c) => {
    inspections.guard(c.req.param("id"))
    await sources.remove(c.req.param("id"), c.req.query("deleteCopies") === "1")
    return c.body(null, 204)
  })

  api.get("/sources/:id/files", (c) => {
    const options = fileQuery(c.req.query())
    const source = sources.get(c.req.param("id"))
    return c.json(listFiles(db, source.id, options))
  })

  api.patch("/sources/:id/selection", async (c) => {
    const selection = await body(c, validateSelection, maxInputBytes)
    const source = sources.get(c.req.param("id"))
    updateSelection(db, source.id, selection)
    return c.body(null, 204)
  })

  api.delete("/sources/:id/selection", (c) => {
    const source = sources.get(c.req.param("id"))
    db.run("UPDATE files SET selected = 0 WHERE source_id = ? AND selected = 1", [source.id])
    return c.body(null, 204)
  })

  return api
}
