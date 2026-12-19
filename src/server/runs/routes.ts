import type { Database } from "bun:sqlite"
import Ajv from "ajv"
import { Hono } from "hono"
import { stream } from "hono/streaming"
import { type RestoreSelection, restoreSelectionSchema } from "../../contracts/http/datasets"
import { active, type Running } from "../../contracts/http/runs"
import type { Config } from "../config"
import { savedFile } from "../data/files"
import type { Signals } from "../data/signals"
import { UserError } from "../errors"
import { runRemoval } from "../experiments/removal"
import { body } from "../input"
import type { SystemLog } from "../logs"
import { checkedFile, runDirectory } from "../storage/artifacts"
import { reclaim } from "../storage/removal"
import { downloadRun } from "./archive"
import { downloadEvents, eventSlice } from "./events"
import { readLog } from "./experiment"
import { detail, listRuns, report, seriesEntries } from "./records"
import type { Scheduler } from "./scheduler"
import { verifyRun } from "./verification"

const validRemoval = new Ajv().compile<RestoreSelection>(restoreSelectionSchema)

export function runRoutes(
  db: Database,
  config: Config,
  { scheduler, signals, logs }: { scheduler: Scheduler; signals: Signals; logs: SystemLog },
  isWorkbench: (client: string | undefined) => boolean,
) {
  const api = new Hono()
  let archiving = false
  let verifying = false
  api.get("/runs/:id/usage", (c) => c.json(runRemoval(db, c.req.param("id")).preview))
  api.delete("/runs/:id", async (c) => {
    const id = c.req.param("id")
    const { key } = await body(c, validRemoval)
    if (archiving || verifying) throw new UserError("请等待运行归档或核对结束。", 409)
    db.transaction(() => runRemoval(db, id).remove(key))()
    logs.write("operation", "info", `删除运行 ${id.slice(0, 8)} 及其结果。`, {
      action: "delete",
      target: `运行 ${id.slice(0, 8)}`,
    })
    return c.json({ cleaned: await reclaim(db, config.dataDir, logs, { kind: "run", id }) })
  })
  api.get("/runs/:id/archive", async (c) => {
    if (!isWorkbench(c.req.header("X-BatteryLand"))) throw new UserError("请通过工作台下载运行归档。", 403)
    if (archiving) throw new UserError("正在生成另一份归档，请稍后再试。", 429)
    const id = c.req.param("id")
    const run = await detail(db, id, { dir: runDirectory(config.dataDir, id), allEvents: true })
    archiving = true
    try {
      const response = await downloadRun(config.dataDir, run, c.req.raw.signal)
      logs.write("operation", "info", `生成运行 R${run.number} 的归档。`, {
        action: "export",
        target: `R${run.number}`,
      })
      return response
    } finally {
      archiving = false
    }
  })
  api.post("/runs/:id/verify", (c) => {
    if (verifying) throw new UserError("正在核对另一条运行，请稍后再试。", 429)
    const run = report(db, c.req.param("id"))
    if (run.state !== "succeeded") throw new UserError("请先选择已完成的运行。", 409)
    c.header("Content-Type", "application/x-ndjson; charset=UTF-8")
    return stream(c, async (output) => {
      const stop = new AbortController()
      output.onAbort(() => stop.abort())
      const signal = AbortSignal.any([stop.signal, c.req.raw.signal])
      verifying = true
      try {
        for await (const item of verifyRun(db, config, signals, scheduler.status(run.config.model), run, signal)) {
          if (signal.aborted) break
          await output.writeln(JSON.stringify(item))
          if (item.state !== "checking") {
            const ok = item.state === "verified"
            logs.write(
              "operation",
              ok ? "info" : "warn",
              `运行 R${run.number} 的输入与归档核对${ok ? "完成" : "未通过"}，已核对 ${item.checked}/${item.total} 块电芯。`,
            )
          }
        }
      } finally {
        verifying = false
      }
    })
  })
  api.get("/runs", (c) => {
    const page = Number(c.req.query("page") ?? 1)
    if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000) throw new UserError("页码无效。")
    return c.json({
      ...listRuns(db, page, c.req.query("experiment"), {
        search: c.req.query("search"),
        compatibleWith: c.req.query("compatibleWith"),
        federated: c.req.query("federated") === "1",
        completed: c.req.query("completed") === "1",
      }),
      environment: scheduler.status(),
      inferenceEnvironment: scheduler.status("ONNX"),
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
  api.get("/runs/:id/report", (c) => {
    const result = report(db, c.req.param("id"))
    if (result.state !== "succeeded") throw new UserError("该运行没有完整结果。", 409)
    return c.json(result)
  })
  api.get("/runs/:id/events", (c) =>
    c.json(eventSlice(db, c.req.param("id"), { before: c.req.query("before"), q: c.req.query("q") })),
  )
  // 运行目录里 train.log 的增量；日志初始化之前的启动错误只在 console.log 里
  api.get("/runs/:id/log", async (c) => {
    const run = report(db, c.req.param("id"))
    const cursor = c.req.query("cursor")
    if (cursor !== undefined && !/^\d{1,15}$/.test(cursor)) throw new UserError("日志游标无效。")
    const start = Number(cursor ?? 0)
    const dir = runDirectory(config.dataDir, run.id)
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
  api.get("/runs/:id/series", (c) => c.json(seriesEntries(db, c.req.param("id"))))
  api.post("/runs/:id/series/cancel", (c) => c.json(scheduler.cancelSeries(c.req.param("id"))))
  api.post("/runs/:id/cancel", (c) => c.json(scheduler.cancel(c.req.param("id"))))
  api.get("/runs/:id/cells/:file", (c) => {
    const run = report(db, c.req.param("id"))
    const estimate = run.estimates.find((cell) => cell.id === c.req.param("file"))
    if (!estimate) throw new UserError("未找到本次运行中的预测电芯。", 404)
    return c.json(savedFile(db, estimate.sourceId ?? run.sourceId, estimate))
  })
  // 名称可能带子目录，例如 checkpoint/model.safetensors
  api.get("/runs/:id/artifacts/*", async (c) => {
    const run = report(db, c.req.param("id"))
    const item = run.artifacts.find((a) => a.name === decodeURIComponent(c.req.param("*") ?? ""))
    if (!item || run.state !== "succeeded") throw new UserError("未找到已归档的文件。", 404)
    const file = await checkedFile(runDirectory(config.dataDir, run.id), item)
    return new Response(file, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="R${run.number}-${item.name}"`,
      },
    })
  })
  return api
}
