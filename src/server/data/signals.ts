import type { Database } from "bun:sqlite"
import { numberFields } from "../../contracts/http/experiments"
import type { IncrementalQuery } from "../../contracts/http/incremental"
import type { CellPreview, ReaderStatus, WindowQuery } from "../../contracts/http/signals"
import type { Config } from "../config"
import { ExpiredPreview, UserError } from "../errors"
import type { SystemLog } from "../logs"
import type { ComputeEnvironment } from "../runtime/environments"
import { decode, InspectionReaders, WindowReader } from "../runtime/python"
import { SignalCache } from "../storage/cache"
import type { FeatureCache } from "../storage/features"
import { profileExists, saveProfile } from "./catalog"
import { lookup, readableError, readCell } from "./cells"
import { type LabelInput, verifyLabels } from "./labels"

interface OpenCell {
  threshold: number
  digest: string
  points: Uint32Array
  parts: Uint32Array
}

/** Serialize cache writers. Inspection only reads files and runs in its own bounded pool. */
export class Signals {
  private readonly cache: SignalCache
  private readonly windows: WindowReader
  readonly inspectors: InspectionReaders
  private readonly opened = new Map<string, OpenCell>()
  private readonly pending = new Map<string, Promise<CellPreview>>()
  private readonly reports = new Map<string, Promise<unknown>>()
  private writes: { id: string; digest: string; result: unknown }[] = []
  private commit?: Promise<void>
  private queue = Promise.resolve()
  private closing = false

  constructor(
    config: Config,
    private readonly db: Database,
    private readonly logs: SystemLog,
    private readonly env: ComputeEnvironment,
  ) {
    this.cache = new SignalCache(config.workDir)
    this.windows = new WindowReader(this.env, this.cache.root)
    this.inspectors = new InspectionReaders(this.env, this.cache.root)
  }

  releaseReader() {
    if (this.previewing || this.reports.size || this.windows.busy)
      throw new UserError("正在读取电芯，请稍后再更换或修改 Python 环境。", 409)
    this.windows.close()
    this.inspectors.trim(0)
  }

  requireReader() {
    this.env.requireSelected()
  }

  checkReader(signal: AbortSignal) {
    return this.env.prepare(signal)
  }

  get previewing() {
    return this.pending.size > 0
  }

  async status(prepare = false): Promise<ReaderStatus> {
    if (prepare) await this.env.prepare(undefined, true)
    return { ...this.env.status(), workerActive: this.windows.active, ...(await this.cache.status()) }
  }

  close() {
    this.closing = true
    this.windows.close()
    this.inspectors.trim(0)
    this.env.close()
    return this.queue
  }

  private enqueue<T>(task: () => Promise<T>) {
    const result = this.queue.then(() => {
      if (this.closing) throw new UserError("服务正在关闭。", 503)
      return task()
    })
    this.queue = result.then(
      () => {},
      () => {},
    )
    return result
  }

  clearCache(features?: FeatureCache) {
    return this.enqueue(async () => {
      const result = await (features ?? this.cache).clear()
      this.logs.write(
        "operation",
        "info",
        `已清理 ${result.removed} 份${features ? "特征" : "信号"}缓存，跳过 ${result.skipped} 份。`,
      )
      return result
    })
  }

  verifyLabels(cells: LabelInput[], signal: AbortSignal) {
    return verifyLabels(this.db, cells, signal)
  }

  withCell<T>(sourceId: string, id: string, consume: (fd: number, digest: string) => Promise<T>, signal: AbortSignal) {
    return this.enqueue(() => {
      signal.throwIfAborted()
      return readCell(this.db, sourceId, id, consume, signal)
    })
  }

  async inspect(sourceId: string, id: string) {
    if (this.closing) throw new UserError("服务正在关闭。", 503)
    let reused = true
    const { digest, result } = await readCell(
      this.db,
      sourceId,
      id,
      async (fd, digest, _, inline) => {
        if (profileExists(this.db, digest)) return undefined
        const ongoing = this.reports.get(digest)
        if (ongoing) return ongoing
        reused = false
        const report = this.cache
          .status()
          .then(() => this.inspectors.read(fd, digest, inline))
          .finally(() => this.reports.delete(digest))
        this.reports.set(digest, report)
        return report
      },
      undefined,
      this.inspectors.inlineLimit,
    )
    // Group concurrent workers' results into one durable WAL commit. Each worker holds
    // its slot until commit, so the scheduler bounds this batch even on a slow disk.
    this.writes.push({ id, digest, result })
    this.commit ??= Bun.sleep(6).then(() => {
      const batch = this.writes.splice(0)
      this.commit = undefined
      this.db.transaction(() => {
        for (const row of batch) saveProfile(this.db, row.id, row.digest, row.result)
      })()
    })
    await this.commit
    return { reused }
  }

  preview(sourceId: string, id: string, expected?: string) {
    lookup(this.db, sourceId, id)
    const key = `${id}/${expected ?? ""}`
    const pending = this.pending.get(key)
    if (pending) return pending
    if (this.pending.size >= 12) throw new UserError("等待读取的电芯较多，请稍后再试。", 429)
    const job = this.enqueue(() => this.load(sourceId, id, expected))
      .catch((error) => {
        const failure = readableError(error)
        this.logs.write("compute", "warn", `电芯 ${id.slice(0, 8)} 未能打开。${failure.message}`)
        throw failure
      })
      .finally(() => this.pending.delete(key))
    this.pending.set(key, job)
    return job
  }

  private async load(sourceId: string, id: string, expected?: string): Promise<CellPreview> {
    const { digest, result } = await readCell(this.db, sourceId, id, async (fd, digest, bytes) => {
      if (expected && expected !== digest) throw new UserError("文件内容与原有快照不一致，已停止读取。", 409)
      const snapshot = await this.cache.getOrCreate(digest, bytes, (dir) => decode(this.env, dir, fd, digest))
      const { metadata, quality, audit, cycles } = snapshot.summary
      // Recover the bounded header from existing curve summaries without decoding the PKL again.
      if (quality && !quality.numberPrefix) {
        const numbers = snapshot.summary.cycles.slice(0, numberFields.early_cycles.max).map((cycle) => cycle.number)
        quality.numberPrefix = numbers.some((value, i) => value !== null && value > i + 1) ? numbers : []
      }
      const profile = profileExists(this.db, digest)
        ? undefined
        : quality?.stats && audit
          ? {
              metadata,
              quality,
              audit,
              trajectory: { numbers: cycles.map((c) => c.number), capacities: cycles.map((c) => c.dischargeAh) },
            }
          : await decode(this.env, this.cache.root, fd, digest, "inspect")
      return { ...snapshot, profile }
    })
    const { summary, cached, profile } = result
    saveProfile(this.db, id, digest, profile)
    this.opened.delete(id)
    if (this.opened.size >= 48) {
      const oldest = this.opened.keys().next().value
      if (oldest) this.opened.delete(oldest)
    }
    // Keep only the offsets and the polarity threshold for later queries.
    this.opened.set(id, {
      threshold: Math.max(1e-6, (summary.metadata.nominalAh ?? 0) * 0.01),
      digest,
      points: Uint32Array.from(summary.cycles, (cycle) => cycle.points),
      parts: Uint32Array.from(summary.cycles, (cycle) => cycle.part ?? 0),
    })
    this.logs.write(
      "compute",
      "info",
      `电芯 ${id.slice(0, 8)} 已${cached ? "复用" : "生成"}信号缓存，共 ${summary.cycles.length} 个循环。`,
    )
    const saved = summary.audit
      ? null
      : this.db.query<{ audit: string }, [string]>("SELECT audit FROM cell_observations WHERE digest=?").get(digest)
    return {
      digest,
      cached,
      audit: summary.audit ?? (saved ? JSON.parse(saved.audit) : undefined),
      metadata: summary.metadata,
      cycles: summary.cycles.map(({ part: _, ...cycle }) => cycle),
    }
  }

  async window(sourceId: string, id: string, query: WindowQuery | IncrementalQuery, signal: AbortSignal) {
    lookup(this.db, sourceId, id)
    const cell = this.opened.get(id)
    if (!cell || cell.digest !== query.digest) throw new ExpiredPreview()
    const { cycle } = query
    const points = cell.points[cycle]
    const part = cell.parts[cycle]
    if (!points || part === undefined || ("start" in query && (query.start >= query.end || query.end > points))) {
      throw new UserError("信号范围超出所选循环。", 422)
    }
    try {
      if ("phase" in query)
        return await this.cache.read(cell.digest, () =>
          this.windows.read({ ...query, points, threshold: cell.threshold }, part, signal),
        )
      const { start, end } = query
      const data = await this.cache.read(cell.digest, () => this.windows.read(query, part, signal))
      return { ...data, cycle, start, end, sampled: data.samples.length < end - start }
    } catch (error) {
      const failure = readableError(error)
      if (!signal.aborted && !this.closing)
        this.logs.write("compute", "warn", `电芯 ${id.slice(0, 8)} 第 ${cycle + 1} 条记录读取失败。${failure.message}`)
      throw failure
    }
  }
}
