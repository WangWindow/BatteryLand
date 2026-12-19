import type { Database } from "bun:sqlite"
import { copyFile, mkdir, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { featureVersion, modelVersion } from "../../contracts/compute/training"
import {
  type ExportOptions,
  type ModelAsset,
  type ModelManifest,
  maxModelBytes,
  modelFiles,
} from "../../contracts/http/models"
import { stageComponents } from "../components/stage"
import { fingerprint } from "../data/catalog"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"
import { detail } from "../runs/records"
import type { ComputeEnvironment } from "../runtime/environments"
import { runStep } from "../runtime/steps"
import { checkedFile, inspect, runDirectory, storeArtifact } from "../storage/artifacts"
import type { JobFiles } from "../storage/jobs"
import { availableBytes } from "../storage/paths"
import { assetPath, getModel, previous, queueModel, updateModel } from "./catalog"

async function checkpoint(db: Database, runId: string, name: ExportOptions["checkpoint"], dir: string) {
  const run = await detail(db, runId, { dir })
  const weights = run.artifacts.find((a) => a.name === name)
  const epoch = name === "best.npz" ? run.bestEpoch : run.epoch
  if (run.state !== "succeeded" || !weights || !epoch) throw new UserError("只能导出训练成功并归档的权重。", 409)
  if (run.environment.features !== featureVersion || run.environment.model !== modelVersion)
    throw new UserError("当前版本不支持该运行使用的预处理或模型结构。", 422)
  return { run, weights, epoch }
}

function validate(info: ModelManifest, digest: string) {
  const shape = info.shape
  if (
    info.format !== "batteryland.eol.onnx.v1" ||
    info.edge_device_type !== "cpu" ||
    info.target_task_type !== "eol" ||
    !Number.isFinite(info.reference) ||
    info.preprocessing !== featureVersion ||
    info.modelSha256 !== digest ||
    !Array.isArray(shape) ||
    shape.length !== 4 ||
    shape[0] !== 1 ||
    shape[2] !== 3 ||
    !Number.isInteger(shape[1]) ||
    shape[1] < 1 ||
    shape[1] > 200 ||
    !Number.isInteger(shape[3]) ||
    shape[3] < 16 ||
    shape[3] > 512 ||
    shape[3] % 2 ||
    typeof info.input !== "string" ||
    typeof info.output !== "string" ||
    !info.versions?.onnxruntime
  )
    throw new UserError("模型清单不完整，无法登记。", 422)
}

/** Imports and exports use the same immutable, digest-checked graph registry. */
export class ModelLibrary {
  constructor(
    private readonly db: Database,
    private readonly dataDir: string,
    private readonly logs: SystemLog,
    private readonly jobs: JobFiles,
  ) {}

  async open() {
    const root = join(this.dataDir, "models")
    await mkdir(root, { recursive: true, mode: 0o700 })
    if ((await realpath(root)) !== root) throw new Error("模型目录不允许使用符号链接。")
    await this.interruptPending()
  }

  async interruptPending() {
    for (const { id } of this.db
      .query<{ id: string }, []>("SELECT id FROM model_assets WHERE finished_at IS NULL")
      .all()) {
      this.interrupt(id)
      await this.cleanup(id)
    }
  }

  private interrupt(id: string) {
    updateModel(this.db, id, "interrupted", "上次服务退出时未完成，请重新发起。")
  }

  async export(id: string, options: ExportOptions) {
    const { run, weights } = await checkpoint(this.db, id, options.checkpoint, runDirectory(this.dataDir, id))
    if (run.config.extensions?.model?.digest !== options.trusted_model_sha256)
      throw new UserError("导出自定义模型需要确认信任归档的源码版本。", 409)
    const precision = options.precision ?? "fp32"
    const key = fingerprint([
      "export.v2",
      precision,
      id,
      { checkpoint: options.checkpoint, edge_device_type: options.edge_device_type },
      weights.digest,
      modelVersion,
      featureVersion,
    ])
    const found = previous(this.db, key)
    if (found) return getModel(this.db, found)
    const title = `R${run.number} · ${run.config.model} · ${options.checkpoint === "best.npz" ? "最佳" : "末轮"} · ${precision.toUpperCase()}`
    return queueModel(this.db, crypto.randomUUID(), title, key, id, options.checkpoint, precision)
  }

  async upload(name: string, bytes: ArrayBuffer) {
    if (!name.trim() || name.length > 80 || /\p{Cc}/u.test(name)) throw new UserError("模型名称应为 1 至 80 个字符。")
    if (!bytes.byteLength || bytes.byteLength > maxModelBytes)
      throw new UserError("请上传 32 MiB 以内的非空 ONNX 文件。", 413)
    if ((await availableBytes(this.dataDir)) < bytes.byteLength) throw new UserError("模型目录可用空间不足。", 507)
    const key = new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
    const found = previous(this.db, key)
    if (found) return getModel(this.db, found)
    const id = crypto.randomUUID()
    const dir = assetPath(this.dataDir, id)
    await mkdir(dir, { mode: 0o700 })
    try {
      await writeFile(join(dir, "model.onnx"), new Uint8Array(bytes), { flag: "wx" })
      const existing = previous(this.db, key)
      if (existing) {
        await rm(dir, { recursive: true })
        return getModel(this.db, existing)
      }
      return queueModel(this.db, id, name.trim(), key)
    } catch (error) {
      await rm(dir, { recursive: true, force: true })
      throw error
    }
  }

  private async create(asset: ModelAsset, dir: string) {
    if (!asset.sourceId || !asset.checkpoint || !asset.precision) throw new UserError("模型缺少权重来源。", 409)
    const { run, weights, epoch } = await checkpoint(
      this.db,
      asset.sourceId,
      asset.checkpoint,
      runDirectory(this.dataDir, asset.sourceId),
    )
    const base = runDirectory(this.dataDir, run.id)
    await checkedFile(base, weights)
    await copyFile(join(base, weights.name), join(dir, "weights.npz"))
    await stageComponents(this.db, dir, run.config.extensions, true)
    const request = {
      precision: asset.precision,
      config: run.config,
      runId: run.id,
      runNumber: run.number,
      epoch,
      checkpoint: weights.name,
      digest: weights.digest,
      preprocessing: run.environment.features,
    }
    await writeFile(join(dir, "request.json"), JSON.stringify(request), { flag: "wx" })
    return request
  }

  async process(
    id: string,
    training: ComputeEnvironment,
    inference: ComputeEnvironment,
    signal: AbortSignal,
    gpu?: string,
  ) {
    const dir = assetPath(this.dataDir, id)
    const asset = getModel(this.db, id)
    const exporting = asset.origin === "export"
    const env = exporting ? training : inference
    const label = exporting ? "模型导出" : "模型检查"
    this.logs.write("compute", "info", `${label} ${id.slice(0, 8)} 已开始。`)
    try {
      updateModel(this.db, id, "preparing", exporting ? "正在准备训练与导出环境。" : "正在准备 ONNX 推理环境。")
      await env.prepare(signal)
      if (exporting) env.requireExtra("export")
      signal.throwIfAborted()
      if (exporting) await mkdir(dir, { mode: 0o700 })
      if ((await realpath(dir)) !== dir) throw new UserError("模型目录位置已变化。", 409)
      const work = await this.jobs.create(id)
      const spec = exporting ? await this.create(asset, work) : null
      if (!spec) {
        await storeArtifact(dir, work, "model.onnx")
        const file = await inspect(work, "model.onnx")
        if (previous(this.db, file.digest) !== id) throw new UserError("上传的文件已变化，请重新选择。", 409)
      }
      updateModel(this.db, id, "preparing", spec ? "转换 ONNX 并核对 CPU 输出。" : "检查 ONNX 结构和 CPU 输出。")
      await runStep(env, work, spec ? "export" : "validate", signal, gpu)
      if (spec) {
        updateModel(this.db, id, "preparing", "独立进程测量 CPU 推理用时并生成部署包。")
        await runStep(env, work, "package", signal)
      }
      const files: ModelAsset["files"] = []
      for (const name of modelFiles) {
        if (name === "cpu.zip" && !spec) continue
        if (exporting || name !== "model.onnx") await storeArtifact(work, dir, name)
        files.push(await inspect(dir, name))
      }
      const info: ModelManifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"))
      validate(info, files[0]?.digest ?? "")
      if (
        spec &&
        (info.precision !== spec.precision ||
          !info.benchmark ||
          !Number.isFinite(info.benchmark.medianMs) ||
          !Number.isFinite(info.benchmark.p95Ms) ||
          !Number.isSafeInteger(info.benchmark.peakRssBytes) ||
          !Number.isSafeInteger(info.floatBytes) ||
          (info.precision === "int8" ? !info.quantizedOperators : info.quantizedOperators !== 0) ||
          info.checkpoint !== spec.checkpoint ||
          info.epoch !== spec.epoch ||
          info.weightsSha256 !== spec.digest ||
          info.runId !== spec.runId ||
          info.shape[1] !== spec.config.early_cycles ||
          info.shape[3] !== spec.config.points_per_cycle ||
          !Number.isFinite(info.maxAbsoluteError))
      )
        throw new UserError("模型与来源运行不匹配。", 409)
      signal.throwIfAborted()
      updateModel(this.db, id, "ready", spec ? "已核对 CPU 数值并生成推理包。" : "ONNX 结构和 CPU 试运行通过。", {
        manifest: info,
        files,
      })
      this.logs.write("compute", "info", `${label} ${id.slice(0, 8)} 已完成。`)
    } catch (error) {
      if (signal.aborted && signal.reason?.message === "cancelled")
        updateModel(this.db, id, "cancelled", "模型任务已取消。")
      else if (signal.aborted) this.interrupt(id)
      else {
        if (!(error instanceof UserError)) console.error(error)
        updateModel(
          this.db,
          id,
          "failed",
          error instanceof UserError ? error.message : "模型操作失败，请核对文件、磁盘和计算环境。",
        )
        this.logs.write("compute", "error", `${label} ${id.slice(0, 8)} 失败，详见模型记录。`)
      }
    } finally {
      await this.cleanup(id)
    }
  }

  async cleanup(id: string) {
    const dir = assetPath(this.dataDir, id)
    try {
      if ((await realpath(dir)) !== dir) return
      if (getModel(this.db, id).state !== "ready") {
        await rm(dir, { recursive: true, force: true })
        return
      }
      await rm(join(dir, "tmp"), { recursive: true, force: true })
      for (const name of ["weights.npz", "request.json"])
        await unlink(join(dir, name)).catch((error) => {
          if (error.code !== "ENOENT") throw error
        })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        this.logs.write("compute", "warn", `模型 ${id.slice(0, 8)} 的临时目录未能清理。`)
    }
  }
}
