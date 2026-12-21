import type { Database } from "bun:sqlite"
import type { InspectionJob } from "../../contracts/http/catalog"
import { defaultQuery, type InspectionRequest } from "../../contracts/http/data"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"
import type { BackgroundPool } from "../runs/background"
import { saveFailure } from "./catalog"
import { readableError } from "./cells"
import { type SelectedFile, selection } from "./files"
import type { Signals } from "./signals"

/** Only completed reports persist. Restarting a process never resumes pickle authorization. */
export class Inspections {
  private job: InspectionJob | null = null
  private running?: Promise<void>
  private closing = false
  private cancel?: AbortController

  constructor(
    private readonly db: Database,
    private readonly signals: Signals,
    private readonly logs: SystemLog,
    private readonly pool: BackgroundPool,
  ) {}

  status() {
    return this.job
  }

  guard(sourceId: string) {
    if (this.running && this.job?.sourceId === sourceId)
      throw new UserError("该目录正在建立分析索引。请先停止任务或等待完成。", 409)
  }

  start(sourceId: string, { key, scope, query = defaultQuery }: InspectionRequest) {
    if (this.running || this.closing) throw new UserError("正在建立分析索引，请稍后再试。", 409)
    const { files } = selection(this.db, sourceId, key, query)
    const batch = scope === "remaining" ? files.filter((file) => !file.digest || file.outdated) : files
    if (!batch.length) throw new UserError("该范围内没有需要建立分析索引的文件。", 409)
    this.signals.requireReader()
    const job: InspectionJob = {
      id: crypto.randomUUID(),
      sourceId,
      state: "running",
      total: batch.length,
      completed: 0,
      failed: 0,
      reused: 0,
      workers: 0,
      reason: "等待调度",
      inFlight: 0,
      peakWorkers: 0,
      paused: false,
      current: null,
      error: null,
      startedAt: Date.now(),
      finishedAt: null,
    }
    this.job = job
    this.cancel = new AbortController()
    this.running = this.run(job, batch, this.cancel.signal).finally(() => {
      this.running = undefined
    })
    return job
  }

  pause(id: string, paused: boolean) {
    const job = this.job
    if (!job || job.id !== id || job.state !== "running") throw new UserError("分析索引任务已结束或变化。", 409)
    if (job.paused === paused) return job
    job.paused = paused
    job.reason = paused ? (job.inFlight ? "暂停中，正在等待已领取的文件" : "已暂停") : "等待调度"
    this.logs.write(
      "operation",
      "info",
      `${paused ? "暂停" : "继续"}分析索引 ${id.slice(0, 8)}，已处理 ${job.completed}/${job.total}。`,
      { action: paused ? "pause" : "start", target: `分析索引 ${job.id.slice(0, 8)}` },
    )
    return job
  }

  stop(id: string) {
    if (this.job?.id !== id) throw new UserError("分析索引任务已变化。", 409)
    if (this.job.state === "running") {
      this.job.paused = false
      this.job.reason = "等待已领取的文件完成"
      this.job.state = "stopping"
      if (!this.closing)
        this.logs.write("operation", "info", "停止建立分析索引。", {
          action: "stop",
          target: `分析索引 ${id.slice(0, 8)}`,
        })
      this.cancel?.abort()
    }
    return this.job
  }

  async close() {
    this.closing = true
    if (this.job) this.stop(this.job.id)
    await this.running
  }

  private async run(job: InspectionJob, batch: SelectedFile[], signal: AbortSignal) {
    const label = `分析索引批次 ${job.id.slice(0, 8)}`
    this.logs.write(
      "compute",
      "info",
      `${label} 开始，数据源 ${job.sourceId.slice(0, 8)}，共 ${batch.length} 个文件。`,
      { action: "start", target: `分析索引 ${job.id.slice(0, 8)}` },
    )
    try {
      // A missing dependency must never mark every cell as corrupt.
      await this.signals.checkReader(signal)
      await this.pool.run(
        batch,
        signal,
        (file) => this.processFile(job, label, file),
        ({ workers, reason, active }) => {
          this.signals.inspectors.trim(workers)
          const first = active[0]
          job.inFlight = active.length
          job.workers = workers
          if (job.state === "running") job.reason = reason
          job.peakWorkers = Math.max(job.peakWorkers, active.length)
          job.current = first ? `${first.group}/${first.name}` : null
        },
        () => job.paused,
      )
      job.state = job.completed === job.total ? "completed" : "stopped"
    } catch (error) {
      job.state = signal.aborted ? "stopped" : "failed"
      job.error = signal.aborted ? null : readableError(error).message
    } finally {
      job.finishedAt = Date.now()
      job.current = null
      job.paused = false
      job.inFlight = 0
      job.workers = 0
      job.reason = null
      const action = job.state === "completed" ? "完成" : job.state === "failed" ? "中断" : "已停止"
      const summary = `处理 ${job.completed}/${job.total}，失败 ${job.failed}，复用 ${job.reused}，峰值并行 ${job.peakWorkers}。${job.error ?? ""}`
      try {
        this.db.run(
          `INSERT INTO finished_inspections(id,source_id,name,state,message,completed,total,created_at,finished_at)
          SELECT ?,id,'分析索引 · '||name,?,?,?,?,?,? FROM sources WHERE id=?`,
          [
            job.id,
            job.state === "completed" ? "succeeded" : job.state === "stopped" ? "cancelled" : "failed",
            summary,
            job.completed,
            job.total,
            job.startedAt,
            job.finishedAt,
            job.sourceId,
          ],
        )
      } catch {
        this.logs.write("system", "warn", `${label} 无法写入调度历史，请检查数据库和磁盘空间。`)
      }
      this.logs.write(
        "compute",
        job.error ? "error" : job.failed ? "warn" : "info",
        `${label} ${action}，已处理 ${job.completed}/${job.total}，最多同时处理 ${job.peakWorkers} 个，复用 ${job.reused}，失败 ${job.failed}。${job.error ?? ""}`,
      )
    }
  }
  private async processFile(job: InspectionJob, label: string, file: SelectedFile) {
    try {
      const { reused } = await this.signals.inspect(job.sourceId, file.id)
      if (reused) job.reused++
    } catch (error) {
      if (this.closing) return
      const failure = readableError(error)
      if (failure.status === 503 || failure.status === 507) throw failure
      saveFailure(this.db, file.id, failure.message)
      job.failed++
      this.logs.write("compute", "warn", `${label} 文件 ${file.id.slice(0, 8)}。${failure.message}`)
    }
    job.completed++
  }
}
