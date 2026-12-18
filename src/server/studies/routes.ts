import type { Database } from "bun:sqlite"
import Ajv from "ajv"
import { Hono } from "hono"
import { type CreateStudy, createStudySchema, planStudySchema, type StudySpec } from "../../contracts/http/studies"
import { UserError } from "../errors"
import { body } from "../input"
import type { SystemLog } from "../logs"
import type { Scheduler } from "../runs/scheduler"
import { describe, options } from "./inputs"
import { listStudies, study } from "./records"

const ajv = new Ajv()
const valid = ajv.compile<StudySpec>(planStudySchema)
const create = ajv.compile<CreateStudy>(createStudySchema)
export function studyRoutes(db: Database, scheduler: Scheduler, logs: SystemLog) {
  const api = new Hono()
  const { studies } = scheduler
  api.get("/", (c) => c.json(listStudies(db)))
  api.get("/options", (c) => c.json(options(db).map(describe)))
  api.post("/plan", async (c) => c.json(await studies.preview(await body(c, valid, 128 * 1024))))
  api.get("/cache", async (c) => c.json(await studies.cache.status()))
  api.delete("/cache", async (c) => {
    if (db.query("SELECT 1 FROM study_jobs WHERE finished_at IS NULL").get())
      throw new UserError("请等待分析任务结束再清理缓存。", 409)
    const result = await studies.clear()
    logs.write("operation", "info", `清理 ${result.removed} 份域分析缓存。`, { action: "clear", target: "域分析缓存" })
    return c.json(result)
  })
  api.post("/", async (c) => {
    const input = await body(c, create, 128 * 1024)
    if (input.spec.space === "model") await scheduler.devices.requireGpu()
    return c.json(await studies.submit(input), 202)
  })
  api.get("/:id", (c) => c.json(study(db, c.req.param("id"))))
  api.post("/:id/cancel", (c) => c.json(studies.cancel(c.req.param("id"))))
  api.delete("/:id", (c) => {
    const id = c.req.param("id")
    const job = study(db, id)
    if (!job.finishedAt || scheduler.queue.running(id)) throw new UserError("请先停止分析任务，等待文件清理完成。", 409)
    db.run("DELETE FROM study_jobs WHERE id=?", [id])
    logs.write("operation", "info", "删除域分析报告，保留原始数据和模型。", { action: "delete", target: job.name })
    return c.body(null, 204)
  })
  return api
}
