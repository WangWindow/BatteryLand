import type { Database } from "bun:sqlite"
import { Hono } from "hono"
import { downloadPrefix } from "../../contracts/http/format"
import { active, type Running } from "../../contracts/http/runs"
import type { Config } from "../config"
import { savedFile } from "../data/files"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"
import { artifactResponse, checkedFile, runDirectory } from "../storage/artifacts"
import { downloadRun } from "./archive"
import { downloadEvents, eventSlice } from "./events"
import { readLog } from "./experiment"
import { files } from "./outcome"
import { detail, listRuns, report, runSummary, seriesEntries } from "./records"
import type { Scheduler } from "./scheduler"

export function runRoutes(
  db: Database,
  config: Config,
  { scheduler, logs }: { scheduler: Scheduler; logs: SystemLog },
  archive: { runId?: string },
  isWorkbench: (client: string | undefined) => boolean,
) {
  const api = new Hono()
  api.get("/runs/:id/archive", async (c) => {
    if (!isWorkbench(c.req.header("X-BatteryLand"))) throw new UserError("请通过工作台下载运行归档。", 403)
    if (archive.runId) throw new UserError("正在生成另一份归档，请稍后再试。", 429)
    const id = c.req.param("id")
    archive.runId = id
    try {
      const run = await detail(db, id, { dir: runDirectory(config.dataDir, id), allEvents: true })
      const response = await downloadRun(config.dataDir, run, c.req.raw.signal)
      logs.write("operation", "info", `生成实验「${run.name}」的归档。`, {
        action: "export",
        target: run.name,
      })
      return response
    } finally {
      archive.runId = undefined
    }
  })
  api.get("/runs", async (c) => {
    const page = Number(c.req.query("page") ?? 1)
    if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000) throw new UserError("页码无效。")
    return c.json({
      ...(await listRuns(db, config.dataDir, page, c.req.query("experiment"), {
        search: c.req.query("search"),
        compatibleWith: c.req.query("compatibleWith"),
        compareTo: c.req.query("compareTo"),
        federated: c.req.query("federated") === "1",
        completed: c.req.query("completed") === "1",
      })),
      environment: scheduler.status(),
    })
  })
  api.get("/runs/status", (c) =>
    c.json(
      db
        .query<Running, []>(`SELECT id,number,state,epoch,coalesce(json_extract(config,'$.epochs'),0) AS epochs,
    count(*) OVER () AS count FROM runs WHERE finished_at IS NULL ORDER BY number LIMIT 1`)
        .get(),
    ),
  )
  api.get("/runs/:id/report", async (c) => {
    const id = c.req.param("id")
    const result = await report(db, id, runDirectory(config.dataDir, id))
    if (result.state !== "succeeded") throw new UserError("该运行没有完整结果。", 409)
    return c.json(result)
  })
  api.get("/runs/:id/events", (c) =>
    c.json(eventSlice(db, c.req.param("id"), { before: c.req.query("before"), q: c.req.query("q") })),
  )
  // 运行目录里 train.log 的增量；日志初始化之前的启动错误只在 console.log 里
  api.get("/runs/:id/log", async (c) => {
    const id = c.req.param("id")
    const run = runSummary(db, id)
    const cursor = c.req.query("cursor")
    if (cursor !== undefined && !/^\d{1,15}$/.test(cursor)) throw new UserError("日志游标无效。")
    const start = Number(cursor ?? 0)
    const dir = runDirectory(config.dataDir, id)
    let chunk = await readLog(dir, start, "train.log")
    if (start === 0 && chunk.size === 0) chunk = await readLog(dir, 0, "console.log")
    return c.json({ ...chunk, active: active(run.state) })
  })
  api.get("/runs/:id/events/download", (c) => {
    if (!isWorkbench(c.req.header("X-BatteryLand"))) throw new UserError("请通过工作台导出日志。", 403)
    return downloadEvents(db, c.req.param("id"), c.req.raw.signal)
  })
  api.get("/runs/:id", async (c) => {
    const id = c.req.param("id")
    return c.json(await detail(db, id, { dir: runDirectory(config.dataDir, id) }))
  })
  api.get("/runs/:id/series", async (c) => c.json(await seriesEntries(db, config.dataDir, c.req.param("id"))))
  api.post("/runs/:id/series/cancel", async (c) => c.json(await scheduler.cancelSeries(c.req.param("id"))))
  api.post("/runs/:id/cancel", (c) => c.json(scheduler.cancel(c.req.param("id"))))
  api.get("/runs/:id/cells/:file", async (c) => {
    const id = c.req.param("id")
    const run = await report(db, id, runDirectory(config.dataDir, id))
    const estimate = run.estimates.find((cell) => cell.id === c.req.param("file"))
    if (!estimate) throw new UserError("未找到本次运行中的预测电芯。", 404)
    return c.json(savedFile(db, estimate.sourceId ?? run.sourceId, estimate))
  })
  // 名称可能带子目录，例如 checkpoint/model.safetensors。Hono 5 的通配 * 不出现在参数里，用正则参数取剩余路径。
  api.get("/runs/:id/artifacts/:name{.+}", async (c) => {
    const id = c.req.param("id")
    const name = c.req.param("name")
    const dir = runDirectory(config.dataDir, id)
    const run = await report(db, id, dir)
    // 结束的运行都能下载产物，排查失败的运行需要 train.log
    const item = run.artifacts.find((a) => a.name === name)
    if (!item) throw new UserError("未找到该产物。", 404)
    let file: Awaited<ReturnType<typeof checkedFile>>
    try {
      file = await checkedFile(dir, item)
    } catch (error) {
      // 列出之后文件仍在写入：按最新的大小再取一次
      const latest = (await files(dir)).find((a) => a.name === name)
      if (!latest) throw error
      file = await checkedFile(dir, latest)
    }
    return artifactResponse(
      file,
      `${downloadPrefix(run)}-${item.name.replaceAll("/", "-")}`,
      c.req.query("preview") === "1",
    )
  })
  return api
}
