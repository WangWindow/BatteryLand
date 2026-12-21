import type { Database } from "bun:sqlite"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { CreateStudy, StudyIssue, StudySpec } from "../../contracts/http/studies"
import type { Config } from "../config"
import { readableError, readCell } from "../data/cells"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"
import type { Active, ComputeQueue } from "../runs/queue"
import type { ComputeEnvironment } from "../runtime/environments"
import { FeatureCache } from "../storage/features"
import type { JobFiles } from "../storage/jobs"
import { availableBytes } from "../storage/paths"
import { cacheKey, type Inputs, plan, type StudyFile } from "./inputs"
import { finish, loadStudy, study } from "./records"
import { embed, extract, type Prepared, report, writePlan } from "./worker"

export class Studies {
  readonly cache: FeatureCache
  private serial: Promise<void> = Promise.resolve()
  constructor(
    private db: Database,
    private config: Config,
    private jobs: JobFiles,
    private queue: ComputeQueue,
    private logs: SystemLog,
    private reader: ComputeEnvironment,
    private training: ComputeEnvironment,
  ) {
    this.cache = new FeatureCache(config.workDir, "studies")
  }

  private exclusive<T>(use: () => Promise<T>) {
    const next = this.serial.then(use)
    this.serial = next.then(
      () => {},
      () => {},
    )
    return next
  }

  interrupt() {
    this.db.run(
      "UPDATE study_jobs SET state='interrupted',message='服务已停止，请核对输入后重新分析。',finished_at=? WHERE finished_at IS NULL",
      [Date.now()],
    )
  }

  async preview(spec: StudySpec) {
    await this.cache.status()
    return (await plan(this.db, this.config.dataDir, this.cache, spec)).summary
  }

  async submit({ name, spec, key }: CreateStudy) {
    if (!name.trim() || /[\p{Cc}]/u.test(name)) throw new UserError("请填写分析名称，不能包含控制字符。")
    await this.cache.status()
    this.queue.requireOpen()
    const { inputs, summary } = await plan(this.db, this.config.dataDir, this.cache, spec)
    if (summary.key !== key) throw new UserError("分析输入已变化，请重新核对文件和权重。", 409)
    this.reader.requireSelected()
    if (spec.space === "model") this.training.requireSelected()
    // A deletion can finish while plan() is reading the checkpoint from disk.
    if (
      spec.space === "model" &&
      spec.weights &&
      !this.db
        .query("SELECT 1 FROM runs WHERE id=?1 UNION ALL SELECT 1 FROM imported_weights WHERE id=?1")
        .get(spec.weights.id)
    )
      throw new UserError("所选权重已删除，请重新选择。", 409)
    const id = crypto.randomUUID()
    this.db.run(
      `INSERT INTO study_jobs(id,name,state,message,device,created_at,spec,network,inputs,total)
     VALUES(?,?,'queued','等待调度。',?,?,?,?,?,?)`,
      [
        id,
        name.trim(),
        spec.space === "model" ? "auto" : "cpu",
        Date.now(),
        JSON.stringify(spec),
        summary.network ?? null,
        JSON.stringify(inputs),
        summary.count,
      ],
    )
    this.logs.write("compute", "info", `提交域分析“${name.trim()}”，共 ${summary.count} 块电池。`, {
      action: "start",
      target: name.trim(),
    })
    this.queue.wake()
    return study(this.db, id)
  }

  cancel(id: string) {
    const job = study(this.db, id)
    if (job.finishedAt !== null) return job
    if (this.queue.running(id)) this.queue.cancel(id)
    else finish(this.db, id, "cancelled", "已取消排队。")
    this.logs.write("operation", "info", "已请求停止域分析。", { action: "stop", target: job.name })
    return study(this.db, id)
  }

  clear() {
    return this.exclusive(() => this.cache.clear())
  }

  private async save(dir: string, index: number, key: string) {
    const file = join(dir, `${index}.parquet`)
    if (Bun.file(file).size > 48 * 1024 ** 2) return
    await this.exclusive(async () => this.cache.put(key, await readFile(file), 64 * 1024 ** 2))
  }

  private async prepare(
    file: StudyFile,
    index: number,
    spec: StudySpec,
    inputs: Inputs,
    dir: string,
    signal: AbortSignal,
  ): Promise<Prepared> {
    const { digest, result: cached } = await readCell(
      this.db,
      file.sourceId,
      file.id,
      async (fd, digest) => {
        if (file.digest && file.digest !== digest)
          throw new UserError("文件摘要与所选数据不一致，请重新核对电池。", 409)
        const key = cacheKey(spec, digest, file.name)
        const values = await this.exclusive(() => this.cache.get(key))
        if (values) {
          await writeFile(join(dir, `${index}.parquet`), values, { flag: "wx", mode: 0o600 })
          return true
        }
        await extract(this.reader, dir, fd, digest, file.name, index, spec, inputs.architecture, signal)
        return false
      },
      signal,
    )
    this.db.run("INSERT OR REPLACE INTO study_digests(file_id,digest) VALUES(?,?)", [file.id, digest])
    if (!cached && spec.space === "physical") await this.save(dir, index, cacheKey(spec, digest, file.name))
    return { ...file, index, digest, cached }
  }

  async process(id: string, { stop, card }: Active) {
    const { signal } = stop
    const device = card ? `cuda:${card.info.index}` : "cpu"
    const job = this.db
      .query<{ name: string }, [string, string]>(
        `UPDATE study_jobs SET device=?,state='preparing',message='准备特征读取环境。'
         WHERE id=? AND finished_at IS NULL RETURNING name`,
      )
      .get(device, id)
    if (!job) return
    const issues: StudyIssue[] = []
    try {
      const { inputs, spec } = loadStudy(this.db, id)
      if (spec.space === "model" && !card) throw new UserError("模型分析需要 NVIDIA 显卡。", 409)
      if (spec.space === "model") {
        await this.training.prepare(signal)
        this.training.requirePackages()
      }
      const dir = await this.jobs.create(id)
      await this.reader.prepare(signal)
      const seen = new Map<string, boolean>()
      const files: Prepared[] = []
      let completed = 0
      let reused = 0
      const progress = (message: string) =>
        this.db.run("UPDATE study_jobs SET message=?,completed=?,reused=?,failed=?,issues=? WHERE id=?", [
          message,
          completed,
          reused,
          issues.length,
          JSON.stringify(issues.slice(0, 200)),
          id,
        ])
      while (completed < inputs.files.length) {
        signal.throwIfAborted()
        if ((await availableBytes(dir)) < 16 * 1024 ** 2) throw new UserError("计算目录空间不足，请清理缓存。", 507)
        const count = await this.queue.readers(inputs.files.slice(completed, completed + 4))
        const batch = inputs.files.slice(completed, completed + count)
        progress(`正在读取 ${batch.length} 个文件，已处理 ${completed}/${inputs.files.length}，复用 ${reused}。`)
        const settled = await Promise.allSettled(
          batch.map((item, i) => this.prepare(item, completed + i, spec, inputs, dir, signal)),
        )
        signal.throwIfAborted()
        for (const [index, res] of settled.entries()) {
          completed++
          if (res.status === "rejected") {
            const failure = readableError(res.reason)
            if (failure.status === 507 || failure.status === 503) throw failure
            issues.push({ cell: batch[index]?.name ?? `第 ${completed} 项`, reason: failure.message })
            continue
          }
          const file = res.value
          if (seen.has(file.digest)) {
            if (seen.get(file.digest) !== file.source)
              throw new UserError(`源域与目标域含相同内容的电池 ${file.name}。请重新选择。`, 422)
            issues.push({ cell: file.name, reason: "同一域内存在内容相同的文件，仅使用首份。" })
            continue
          }
          seen.set(file.digest, file.source)
          if (file.cached) reused++
          files.push(file)
        }
      }
      progress("核对分析样本。")
      if (!files.some((f) => f.source) || !files.some((f) => !f.source))
        throw new UserError("至少一侧没有有效样本，请检查文件或调整输入窗口。", 422)
      await writePlan(dir, inputs, files, spec, signal)
      if (spec.space === "model" && files.some((f) => !f.cached)) {
        progress("正在用 NVIDIA 显卡提取模型表示。")
        await embed(this.training, dir, signal, card?.uuid)
        for (const f of files) {
          signal.throwIfAborted()
          if (!f.cached) await this.save(dir, f.index, cacheKey(spec, f.digest, f.name))
        }
      }
      progress("正在比较分布并计算投影。")
      const data = await report(spec.space === "model" ? this.training : this.reader, dir, signal)
      signal.throwIfAborted()
      finish(
        this.db,
        id,
        "ready",
        `共 ${files.length} 块电池，${data.samples} 个样本，复用 ${reused} 个文件。`,
        issues.slice(0, 200),
        data,
      )
      this.logs.write("compute", "info", `域分析“${job.name}”完成，未纳入 ${issues.length} 个文件。`)
    } catch (error) {
      const state = signal.aborted ? (signal.reason?.message === "cancelled" ? "cancelled" : "interrupted") : "failed"
      const message = state === "failed" ? readableError(error).message : "分析已停止，已提取的特征可复用。"
      finish(this.db, id, state, message, issues.slice(0, 200))
      this.logs.write("compute", state === "failed" ? "error" : "warn", `域分析“${job.name}” · ${message}`)
    }
  }
}
