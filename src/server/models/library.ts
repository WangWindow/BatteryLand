import type { Database } from "bun:sqlite"
import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { exportProfiles, hasExportInputs } from "../../contracts/compute/components/catalog"
import { featureVersion, modelVersion } from "../../contracts/compute/training"
import { isEvaluation } from "../../contracts/http/experiments"
import {
  type DeploymentTarget,
  deployment,
  type ExportOptions,
  type ModelAsset,
  type ModelManifest,
  type Precision,
  pointsPerCycle,
} from "../../contracts/http/models"
import { weightLabel } from "../../contracts/http/transfer"
import { registry } from "../components/catalog"
import { fingerprint } from "../data/catalog"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"
import { fileDigest } from "../runs/outcome"
import { runExperiment, stageComponents } from "../runs/platform"
import { runHeader } from "../runs/records"
import type { ComputeEnvironment } from "../runtime/environments"
import { inspect, runDirectory } from "../storage/artifacts"
import { availableBytes } from "../storage/paths"
import { writeBundle } from "./bundle"
import { assetPath, getModel, previous, queueModel, updateModel } from "./catalog"

/** The deployable graph depends on the checkpoint, label scaling and bound model configuration. */
async function source(
  db: Database,
  runId: string,
  dir: string,
  computeDir: string,
  options: Pick<ExportOptions, "precision" | "edge_device_type">,
) {
  const run = await runHeader(db, runId, dir)
  const epoch = run.bestEpoch ?? run.epoch
  if (run.state !== "succeeded" || !epoch || isEvaluation(run.config) || run.environment.engine !== "deeplatform")
    throw new UserError("请选择已完成训练的 DeepPlatform 权重。", 409)
  const entries = registry(db)
  if (run.environment.features !== featureVersion(run.config) || run.environment.model !== modelVersion)
    throw new UserError("权重或预处理版本与当前导出器不兼容。", 422)
  const profiles = exportProfiles(entries)
  const profile = options.precision ? profiles.find((v) => v.precision === options.precision) : profiles[0]
  if (!profile) throw new UserError("当前组件库没有可用的 ONNX 导出配置。", 422)
  if (!hasExportInputs(run.config, entries)) throw new UserError("当前导出器不支持此训练数据的输入布局。", 422)
  const { precision, targets } = profile
  if (options.edge_device_type && !targets.includes(options.edge_device_type))
    throw new UserError(`${precision.toUpperCase()} 不支持 ${options.edge_device_type} 推理包。`, 422)
  const [weights, scaling, config, example] = await Promise.all([
    fileDigest(join(dir, "checkpoint/model.safetensors")),
    fileDigest(join(dir, "checkpoint/scalers.json")),
    fileDigest(join(dir, "config.yaml")),
    fileDigest(join(computeDir, "inference.py")),
  ])
  if (!weights || !scaling || !config) throw new UserError("来源实验缺少权重、标签缩放或配置文件。", 409)
  if (!example) throw new UserError("推理示例文件缺失，请检查软件安装目录。", 409)
  const key = fingerprint([
    "export.v5",
    profile.exporterDigest,
    example,
    precision,
    targets.map((target) => [target, deployment[target].runtime]),
    runId,
    weights,
    scaling,
    config,
    modelVersion,
    run.environment.features,
  ])
  return { run, epoch, weights, key, precision, targets }
}

function validate(info: ModelManifest, spec: Awaited<ReturnType<typeof source>>, digest: string) {
  const { run, precision, targets } = spec
  const channels = run.config.platform?.factory.channels
  if (
    info.format !== "deeplatform.eol.onnx.v1" ||
    info.target_task_type !== run.config.target_task_type ||
    info.modelSha256 !== digest ||
    info.model?.toLowerCase() !== run.config.model.toLowerCase() ||
    info.precision !== precision ||
    info.epoch !== spec.epoch ||
    !Array.isArray(info.shape) ||
    ![4, 5].includes(info.shape.length) ||
    !info.shape.every((value) => Number.isSafeInteger(value) && value > 0) ||
    info.shape[0] !== 1 ||
    info.shape[1] !== run.config.early_cycles ||
    pointsPerCycle(info.shape) !== run.config.points_per_cycle ||
    !Array.isArray(info.channels) ||
    info.shape.at(-2) !== info.channels.length ||
    (channels && JSON.stringify(info.channels) !== JSON.stringify(channels)) ||
    !info.preprocessing ||
    (run.config.platform?.factory.preprocessing && info.preprocessing !== run.environment.features) ||
    typeof info.jsonInput !== "boolean" ||
    !Array.isArray(info.targets) ||
    info.targets.length !== targets.length ||
    targets.some((target) => !info.targets?.includes(target)) ||
    !info.input ||
    !info.output ||
    !Number.isFinite(info.reference) ||
    !Number.isFinite(info.maxAbsoluteError) ||
    ![info.versions?.numpy, info.versions?.onnxruntime].every((v) => v && /^[0-9][a-zA-Z0-9.+-]*$/.test(v))
  )
    throw new UserError("导出的 ONNX 清单与来源实验或推理环境不符。", 409)
}

export class ModelLibrary {
  constructor(
    private readonly db: Database,
    private readonly dataDir: string,
    private readonly computeDir: string,
    private readonly logs: SystemLog,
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

  /** Missing or changed files must not keep a completed export in the deduplication index. */
  private async reusable(key: string, targets: DeploymentTarget[]) {
    const id = previous(this.db, key)
    if (!id) return
    const asset = getModel(this.db, id)
    if (asset.state !== "ready") return asset
    const dir = assetPath(this.dataDir, id)
    const valid: ModelAsset["files"] = []
    const missing = []
    for (const name of ["model.onnx", "manifest.json", ...targets.map((target) => deployment[target].file)]) {
      const item = asset.files.find((f) => f.name === name)
      try {
        if (
          item &&
          (await inspect(dir, name)).bytes === item.bytes &&
          (await fileDigest(join(dir, name))) === item.digest
        ) {
          valid.push(item)
          continue
        }
      } catch (error) {
        if (!(error instanceof UserError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      }
      missing.push(name)
    }
    if (!missing.length) return asset
    // Keep the old manifest and verified files. The new request gets its own directory.
    const message = `${missing.join("、")} 缺失或内容已改变。请使用重新导出的推理包。`
    const result = this.db.run(
      "UPDATE model_assets SET state='failed',message=?,files=? WHERE id=? AND state='ready' AND signature=?",
      [message, JSON.stringify(valid), id, key],
    )
    if (result.changes) this.logs.write("compute", "warn", `「${asset.displayName}」${message}`)
  }

  async export(id: string, options: ExportOptions, preflight: (precision: Precision) => Promise<void>) {
    const { run, key, epoch, precision, targets } = await source(
      this.db,
      id,
      runDirectory(this.dataDir, id),
      this.computeDir,
      options,
    )
    if (run.config.extensions?.model?.digest !== options.trusted_model_sha256)
      throw new UserError("请先确认信任该模型的归档源码。", 409)
    const found = await this.reusable(key, targets)
    if (found) return found
    await preflight(precision)
    const concurrent = previous(this.db, key)
    if (concurrent) return getModel(this.db, concurrent)
    const suffix = ` · ${run.config.model} · ${weightLabel(epoch, !!run.clients.length)} · ${precision.toUpperCase()}`
    const title =
      run.name
        .slice(0, Math.max(1, 80 - suffix.length))
        .replace(/\p{Cs}/gu, "")
        .trimEnd() + suffix
    return queueModel(this.db, crypto.randomUUID(), title, key, id, options.checkpoint, precision)
  }

  private async convert(asset: ModelAsset, dir: string, env: ComputeEnvironment, signal: AbortSignal) {
    if (!asset.sourceId || !asset.precision) throw new UserError("缺少来源实验或精度。", 409)
    const base = runDirectory(this.dataDir, asset.sourceId)
    const spec = await source(this.db, asset.sourceId, base, this.computeDir, { precision: asset.precision })
    if (previous(this.db, spec.key) !== asset.id) throw new UserError("来源实验或导出配置已变化，请重新导出。", 409)
    const experiment = join(dir, "experiment")
    const exported = join(experiment, "export")
    await mkdir(experiment, { mode: 0o700 })
    const model = spec.run.config.extensions?.model
    const components = model ? await stageComponents(this.db, experiment, { model }) : undefined
    updateModel(this.db, asset.id, "preparing", "正在转换 ONNX 并核对输出。")
    await runExperiment(
      env,
      experiment,
      "",
      signal,
      () => {},
      async () => {},
      components,
      {
        source: base,
        precision: asset.precision,
      },
    )
    signal.throwIfAborted()
    const graph = await inspect(exported, "model.onnx", { digest: true })
    await inspect(exported, "example.npy")
    const metadata: ModelManifest = JSON.parse(await readFile(join(exported, "manifest.json"), "utf8"))
    validate(metadata, spec, graph.digest)
    const preprocessing = await inspect(exported, "curves.py", { digest: true })
    if (preprocessing.digest !== metadata.preprocessingSha256) throw new UserError("预处理模块与导出清单不符。", 409)
    const info: ModelManifest = {
      ...metadata,
      weightsSha256: spec.weights,
      runId: spec.run.id,
      checkpoint: "checkpoint",
      model: spec.run.config.model,
    }
    await rename(join(exported, graph.name), join(dir, graph.name))
    await writeFile(join(dir, "manifest.json"), JSON.stringify(info, null, 2), { flag: "wx", mode: 0o600 })
    const files: ModelAsset["files"] = [graph, await inspect(dir, "manifest.json", { digest: true })]
    if ((await availableBytes(dir)) < graph.bytes * spec.targets.length)
      throw new UserError("存储空间不足，无法生成推理包。", 507)
    updateModel(this.db, asset.id, "preparing", "正在生成推理包。")
    for (const target of spec.targets) {
      signal.throwIfAborted()
      const file = await writeBundle(dir, exported, info, this.computeDir, target, signal)
      files.push(await inspect(dir, file, { digest: true }))
    }
    return { manifest: info, files }
  }

  async process(id: string, env: ComputeEnvironment, signal: AbortSignal) {
    const dir = assetPath(this.dataDir, id)
    const asset = getModel(this.db, id)
    const label = `导出「${asset.displayName}」`
    this.logs.write("compute", "info", `${label}已开始。`)
    try {
      updateModel(this.db, id, "preparing", "正在检查导出环境。")
      await env.prepare(signal)
      if (!asset.precision) throw new UserError("导出记录缺少精度，请重新导出。", 409)
      env.requirePackages(asset.precision)
      signal.throwIfAborted()
      await mkdir(dir, { mode: 0o700 })
      if ((await realpath(dir)) !== dir) throw new UserError("模型目录位置已变化。", 409)
      const result = await this.convert(asset, dir, env, signal)
      signal.throwIfAborted()
      updateModel(this.db, id, "ready", "推理包已生成。", result)
      this.logs.write("compute", "info", `${label}已完成。`)
    } catch (error) {
      if (signal.aborted && signal.reason?.message === "cancelled") {
        updateModel(this.db, id, "cancelled", "模型任务已取消。")
        this.logs.write("compute", "warn", `${label}已取消。`)
      } else if (signal.aborted) this.interrupt(id)
      else {
        if (!(error instanceof UserError)) console.error(error)
        const reason = error instanceof UserError ? error.message : "导出失败，请核对来源文件、磁盘和计算环境。"
        updateModel(this.db, id, "failed", reason)
        this.logs.write("compute", "error", `${label}失败。${reason}`)
      }
    } finally {
      await this.cleanup(id)
    }
  }

  async cleanup(id: string) {
    const dir = assetPath(this.dataDir, id)
    try {
      if ((await realpath(dir)) !== dir) return
      if (!getModel(this.db, id).manifest) {
        await rm(dir, { recursive: true, force: true })
        return
      }
      await rm(join(dir, "tmp"), { recursive: true, force: true })
      // 平台任务的实验目录只是过程文件
      await rm(join(dir, "experiment"), { recursive: true, force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        this.logs.write("compute", "warn", `模型 ${id.slice(0, 8)} 的临时目录未能清理。`)
    }
  }
}
