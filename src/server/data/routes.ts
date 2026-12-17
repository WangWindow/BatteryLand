import type { Database } from "bun:sqlite"
import Ajv, { type ValidateFunction } from "ajv"
import { type Context, Hono } from "hono"
import {
  defaultQuery,
  type FileQuery,
  fileQuerySchema,
  type Library,
  type Registration,
  registerSchema,
  type Selection,
  selectionSchema,
} from "../../contracts/http/data"
import type { Config } from "../config"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"
import { listFiles, updateSelection } from "./files"
import { Sources } from "./sources"

const ajv = new Ajv()
const validateRegistration = ajv.compile<Registration>(registerSchema)
const validateSelection = ajv.compile<Selection>(selectionSchema)
const validateQuery = ajv.compile<FileQuery>(fileQuerySchema)

async function body<T>(context: Context, validate: ValidateFunction<T>): Promise<T> {
  const input: unknown = await context.req.json().catch(() => null)
  if (!validate(input)) throw new UserError("请求内容不符合格式，请检查输入。")
  return input
}

export function dataRoutes(db: Database, instance: string, config: Config, logs: SystemLog) {
  const sources = new Sources(db, config.dataDir, logs)
  const api = new Hono()

  api.get("/library", (c) =>
    c.json({
      instance,
      version: config.version,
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
    return c.json(await sources.index(source.path, source.id))
  })

  api.delete("/sources/:id", (c) => {
    sources.remove(c.req.param("id"))
    return c.body(null, 204)
  })

  api.get("/sources/:id/files", (c) => {
    const query = c.req.query()
    const options = { ...defaultQuery, ...query, page: Number(query.page ?? 1) }
    if (!validateQuery(options)) throw new UserError("筛选条件或页码无效。")
    const source = sources.get(c.req.param("id"))
    return c.json(listFiles(db, source.id, options))
  })

  api.patch("/sources/:id/selection", async (c) => {
    const selection = await body(c, validateSelection)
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
