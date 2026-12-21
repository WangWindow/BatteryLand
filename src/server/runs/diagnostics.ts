import type { Database } from "bun:sqlite"
import { realpath, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { supportsEmbedding } from "../../contracts/compute/components/catalog"
import { isTransfer, shortenedWindow } from "../../contracts/compute/transfer"
import type { Analysis, AnalyzeDomains, TransferConfig } from "../../contracts/http/transfer"
import { registry } from "../components/catalog"
import { fingerprint } from "../data/catalog"
import type { Signals } from "../data/signals"
import { UserError } from "../errors"
import { validated } from "../experiments/drafts"
import { loadProjection, projectionInputs, projectionVersion } from "../experiments/projection"
import type { SystemLog } from "../logs"
import type { ComputeEnvironment } from "../runtime/environments"
import { runStep } from "../runtime/steps"
import { runDirectory } from "../storage/artifacts"
import type { FeatureCache } from "../storage/features"
import type { JobFiles } from "../storage/jobs"
import { prepareInputs } from "./features"
import { modelSection } from "./outcome"

interface Spec {
  config: TransferConfig
  size: number
}
type Row = Omit<Analysis, "result"> & { result: string | null }
const current = "state IN ('queued','preparing','ready')"

function signature(source: string, checkpoint: string, split: string, seed: number, size: number, cutoff?: number) {
  const fields = [projectionVersion, source, checkpoint, split, seed, size]
  if (cutoff !== undefined) fields.push(cutoff)
  return fingerprint(fields)
}

export function getAnalysis(db: Database, id: string): Analysis {
  const row = db.query<Row, [string]>("SELECT id,state,message,result FROM domain_analyses WHERE id=?").get(id)
  if (!row) throw new UserError("未找到该域诊断记录。", 404)
  return { ...row, result: row.result ? JSON.parse(row.result) : null }
}

export function findAnalysis(
  db: Database,
  source: string,
  checkpoint: string,
  split: string,
  seed: number,
  size: number,
  cutoff?: number,
) {
  const key = signature(source, checkpoint, split, seed, size, cutoff)
  const row = db
    .query<{ id: string }, [string]>(`SELECT id FROM domain_analyses WHERE signature=? AND ${current}`)
    .get(key)
  return row ? getAnalysis(db, row.id) : null
}

export class Diagnostics {
  constructor(
    private readonly db: Database,
    private readonly dataDir: string,
    private readonly logs: SystemLog,
    private readonly jobs: JobFiles,
  ) {}
  async interrupt() {
    const jobs = this.db
      .query<{ id: string }, []>("SELECT id FROM domain_analyses WHERE state IN ('queued','preparing')")
      .all()
    for (const { id } of jobs) {
      this.update(id, "interrupted", "上次诊断已中断，请重新选择并确认数据。")
      await this.discardLegacy(id)
    }
  }
  async submit(input: AnalyzeDomains) {
    const config = await validated(this.db, this.dataDir, input.yaml)
    if (!isTransfer(config) || (config.target_train_sizes && !config.target_train_sizes.includes(input.size)))
      throw new UserError("请选择迁移实验中的目标训练电芯数。", 422)
    const { source_run_id: source, source_checkpoint: weight, split_id: split, seed } = config
    if (!supportsEmbedding(config, registry(this.db))) throw new UserError("这组模型与数据工厂不支持特征诊断。", 422)
    const cutoff = shortenedWindow(config)
    if (!this.db.query("SELECT 1 FROM runs WHERE id=?").get(source))
      throw new UserError("模型特征诊断需要可追溯的源运行。", 422)
    await projectionInputs(this.db, this.dataDir, config, input.size)
    const found = findAnalysis(this.db, source, weight, split, seed, input.size, cutoff)
    if (found) return found
    const id = crypto.randomUUID()
    const spec: Spec = { config, size: input.size }
    this.db.run(
      `INSERT INTO domain_analyses(id,signature,created_at,source_id,split_id,spec,state,message)
      VALUES (?,?,?,?,?,?,'queued','等待可用的 NVIDIA 显卡。')`,
      [id, signature(source, weight, split, seed, input.size, cutoff), Date.now(), source, split, JSON.stringify(spec)],
    )
    this.logs.write("compute", "info", `已提交早期特征诊断 ${id.slice(0, 8)}。`)
    return getAnalysis(this.db, id)
  }
  cancel(id: string) {
    this.update(id, "cancelled", "已取消域诊断。")
  }
  private update(id: string, state: Analysis["state"], message: string, result?: Analysis["result"]) {
    this.db.run(
      "UPDATE domain_analyses SET state=?,message=?,result=?,finished_at=? WHERE id=? AND state IN ('queued','preparing')",
      [
        state,
        message,
        result ? JSON.stringify(result) : null,
        state === "preparing" || state === "queued" ? null : Date.now(),
        id,
      ],
    )
  }
  // Earlier releases staged interrupted analyses alongside the database.
  private async discardLegacy(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) return
    const dir = join(this.dataDir, "diagnostics", id)
    try {
      if ((await realpath(dir)) === dir) await rm(dir, { recursive: true, force: true })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        this.logs.write("compute", "warn", `域诊断 ${id.slice(0, 8)} 临时文件未清理。`)
    }
  }
  async process(
    id: string,
    env: ComputeEnvironment,
    signals: Signals,
    cache: FeatureCache,
    signal: AbortSignal,
    gpu?: string,
  ) {
    try {
      const row = this.db.query<{ spec: string }, [string]>("SELECT spec FROM domain_analyses WHERE id=?").get(id)
      if (!row) throw new UserError("未找到诊断配置。", 404)
      const { config, size }: Spec = JSON.parse(row.spec)
      this.update(id, "preparing", "正在核对源域和目标域。")
      const { cells, sourceCount, architecture } = await projectionInputs(this.db, this.dataDir, config, size)
      if (env.status().state !== "ready") {
        this.update(id, "preparing", "正在检查模型分析环境。")
        await env.prepare(signal)
        signal.throwIfAborted()
      }
      const dir = await this.jobs.create(id)
      const source = runDirectory(this.dataDir, config.source_run_id)
      await writeFile(
        join(dir, "diagnose.json"),
        JSON.stringify({
          model: await modelSection(source, architecture),
          checkpoint: join(source, "checkpoint", "model.safetensors"),
          shape: [config.early_cycles, 3, config.points_per_cycle],
          width: config.width,
          count: cells.length,
        }),
        { flag: "wx" },
      )
      await prepareInputs(config, cells, dir, signals, env, cache, signal, (done, reused) => {
        if (done % 5 === 0 || done === 1)
          this.update(id, "preparing", `检查训练电芯 ${done}/${cells.length} · 复用 ${reused} 块特征。`)
      })
      this.update(id, "preparing", "正在提取源模型特征并计算主成分。")
      await runStep(env, dir, signal, gpu)
      const result = await loadProjection(dir, config, size, cells, sourceCount)
      signal.throwIfAborted()
      this.update(id, "ready", "已完成域诊断。", result)
      this.logs.write("compute", "info", `特征诊断 ${id.slice(0, 8)} 已完成。`)
    } catch (e) {
      if (signal.aborted) {
        if (signal.reason?.message === "cancelled") this.cancel(id)
        else this.update(id, "interrupted", "服务已停止，请重新发起诊断。")
      } else {
        if (!(e instanceof UserError)) console.error(e)
        this.update(
          id,
          "failed",
          e instanceof UserError ? e.message : "域诊断失败，请核对已保存的权重、磁盘与计算环境。",
        )
        this.logs.write("compute", "error", `特征诊断 ${id.slice(0, 8)} 失败。`)
      }
    }
  }
}
