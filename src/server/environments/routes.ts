import Ajv from "ajv"
import { Hono } from "hono"
import {
  type AssignEnvironment,
  assignEnvironment,
  type ChangePackages,
  type CreateEnvironment,
  changePackages,
  createEnvironment,
  type ImportEnvironment,
  importEnvironment,
  renameEnvironment,
} from "../../contracts/http/environments"
import { body } from "../input"
import type { EnvironmentManager } from "./manager"

const ajv = new Ajv()
const create = ajv.compile<CreateEnvironment>(createEnvironment)
const register = ajv.compile<ImportEnvironment>(importEnvironment)
const assign = ajv.compile<AssignEnvironment>(assignEnvironment)
const rename = ajv.compile<{ name: string }>(renameEnvironment)
const packages = ajv.compile<ChangePackages>(changePackages)

export function environmentRoutes(manager: EnvironmentManager) {
  const api = new Hono()
  api.get("/", (c) => c.json(manager.catalog()))
  api.get("/discover", async (c) => c.json(await manager.discover()))
  api.post("/", async (c) => c.json(manager.create(await body(c, create)), 202))
  api.post("/register", async (c) =>
    c.json({ id: await manager.register(await body(c, register), c.req.raw.signal) }, 201),
  )
  api.put("/selection", async (c) => {
    manager.assign(await body(c, assign))
    return c.body(null, 204)
  })
  api.delete("/operations/:id", (c) => {
    manager.cancel(c.req.param("id"))
    return c.body(null, 204)
  })
  api.patch("/:id", async (c) => {
    manager.rename(c.req.param("id"), (await body(c, rename)).name)
    return c.body(null, 204)
  })
  api.delete("/:id", async (c) => {
    await manager.remove(c.req.param("id"), c.req.query("files") === "true")
    return c.body(null, 204)
  })
  api.get("/:id/packages", async (c) => c.json(await manager.packages(c.req.param("id"), c.req.raw.signal)))
  api.post("/:id/packages", async (c) => c.json(manager.change(c.req.param("id"), await body(c, packages)), 202))
  return api
}
