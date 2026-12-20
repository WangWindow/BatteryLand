import type { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { copyFile, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { makeZip } from "client-zip"
import { Document, parseDocument } from "yaml"
import { featureVersion, modelVersion } from "../../contracts/compute/training"
import {
  type ExportOptions,
  type ModelAsset,
  type ModelManifest,
  maxModelBytes,
  modelFiles,
} from "../../contracts/http/models"
import { fingerprint } from "../data/catalog"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"
import { fileDigest } from "../runs/outcome"
import { runExperiment } from "../runs/platform"
import { report } from "../runs/records"
import type { ComputeEnvironment } from "../runtime/environments"
import { inspect, runDirectory } from "../storage/artifacts"
import { availableBytes } from "../storage/paths"
import { assetPath, getModel, previous, queueModel, updateModel } from "./catalog"
import infer from "./infer.py" with { type: "text" }

/** deeplatform 的导出或检查任务写出的清单。 */
interface PlatformManifest {
  modelSha256: string
  shape: ModelManifest["shape"]
  input: string
  output: string
  reference: number
  benchmark: ModelManifest["benchmark"]
  versions: Record<string, string>
  precision?: ExportOptions["precision"]
  floatBytes?: number
  quantizedOperators?: number
  floatMaxAbsoluteError?: number
  sourceReference?: number
  maxAbsoluteError?: number
}

/** 只有 deeplatform 训练并归档的运行能导出：权重是它实验目录里的 checkpoint/model.safetensors。 */
async function source(db: Database, runId: string, dir: string) {
  const run = await report(db, runId, dir)
  const model = join(dir, "checkpoint", "model.safetensors")
  const digest = await fileDigest(model)
  if (!digest || run.environment.engine !== "deeplatform")
    throw new UserError("只能导出由 deeplatform 训练成功并归档的 checkpoint。", 409)
  if (run.state !== "succeeded" || !(run.bestEpoch ?? run.epoch))
    throw new UserError("只能导出训练成功并归档的权重。", 409)
  const weights = { name: "checkpoint/model.safetensors", digest, bytes: (await stat(model)).size }
  if (run.environment.features !== featureVersion || run.environment.model !== modelVersion)
    throw new UserError("当前版本不支持该运行使用的预处理或模型结构。", 422)
  return { run, weights, epoch: run.bestEpoch ?? run.epoch }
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

/** 与平台核对转换结果时相同的合成输入：不包含任何电芯记录。 */
function synthetic(shape: number[]) {
  const cycles = shape[1] ?? 0
  const points = shape[3] ?? 0
  const values = new Float32Array(cycles * 3 * points)
  const half = points / 2
  for (let cycle = 0; cycle < cycles; cycle++) {
    const decay = cycles === 1 ? 1 : 1 - (0.05 * cycle) / (cycles - 1)
    for (let i = 0; i < points; i++) {
      const t = (i < half ? i : i - half) / (half - 1)
      const charging = i < half
      const offset = cycle * 3 * points
      values[offset + i] = charging ? 0.8 + t * 0.2 : 1.0 - t * 0.2
      values[offset + points + i] = charging ? 1 - t * 0.7 : -1
      values[offset + 2 * points + i] = t * decay
    }
  }
  return values
}

/** NumPy 1.0 的 .npy：小端 float32，按 C 顺序。 */
function numpy(values: Float32Array, shape: number[]) {
  const header = `{'descr': '<f4', 'fortran_order': False, 'shape': (${shape.join(", ")},), }`
  const meta = `${header}${" ".repeat((64 - ((10 + header.length + 1) % 64)) % 64)}\n`
  const bytes = Buffer.alloc(10 + meta.length + values.byteLength)
  bytes.write("\x93NUMPY", 0, "latin1")
  bytes[6] = 1
  bytes.writeUInt16LE(meta.length, 8)
  bytes.write(meta, 10, "latin1")
  Buffer.from(values.buffer, values.byteOffset, values.byteLength).copy(bytes, 10 + meta.length)
  return bytes
}

function precisionNote(precision: ModelManifest["precision"]) {
  switch (precision) {
    case "fp16":
      return "权重和矩阵乘为半精度，层归一化等对精度敏感的运算和输入输出保持 float32。"
    case "int8":
      return "INT8 对常量权重做动态量化，部分运算仍为浮点。"
    default:
      return "权重和计算都是单精度。"
  }
}

function readme(info: ModelManifest, name: string) {
  const cycles = info.shape[1]
  const points = info.shape[3]
  return `# BatteryLand · ${info.model} CPU 推理

来源实验「${name}」，采用第 ${info.epoch} 轮的权重。目标为寿命终点 EOL，单位为圈，模型内部已完成标签还原。

## 首次使用

解压后保留全部文件，在装有 Python 3.12 及以上版本的主机上执行。仅加载自己信任的模型。

\`\`\`bash
python -m pip install -r requirements.txt
python infer.py
\`\`\`

默认输入 \`example.npy\` 是合成的 float32 数组，形状为 ${info.shape.join(" × ")}（批次、循环记录、通道、采样点），只用于数值核对。
脚本能通过校验时，输出应与清单里的参考值 ${info.reference.toFixed(6)} 圈一致。

导出精度为 ${(info.precision ?? "fp32").toUpperCase()}。${precisionNote(info.precision)}
相对训练模型，三组合成输入上的最大绝对偏差为 ${(info.maxAbsoluteError ?? 0).toFixed(6)} 圈。
精度与性能随硬件和数据变化，请在目标设备上复核。\`python infer.py --benchmark\` 记录单样本的 CPU 耗时和进程内存。

## 使用自己的电芯

\`python infer.py cell.json\` 读取一个 BatteryLife JSON 对象：需要正的 \`nominal_capacity_in_Ah\` 和按采集顺序排列的
\`cycle_data\`，每条循环包含等长的 \`voltage_in_V\`、\`current_in_A\`、\`charge_capacity_in_Ah\` 和
\`discharge_capacity_in_Ah\`。按采集顺序选取前 ${cycles} 条记录，请自行确保窗口早于 EOL。

也可以用 \`python infer.py input.npy\` 读取预处理后的 float32 数组，形状为 ${info.shape.join(" × ")}。
电流达到正负 0.01 C 的点分别进入充电和放电段，去掉无效测量与负容量；按采集顺序线性插值，两段各占 ${points / 2} 个点，
先充后放。三个通道依次是按本圈峰值归一化的电压、电流倍率和相对额定容量，算法见 \`batteryland_compute/data/features.py\`。
可复用 \`infer.session\` 与 \`infer.predict\` 完成多次推理。
`
}

/** CPU 推理包：模型、清单、推理脚本、特征提取代码、合成示例和依赖清单。 */
async function bundle(dir: string, info: ModelManifest, name: string, computeDir: string) {
  const entries: Record<string, Bun.BunFile | string | Uint8Array> = {
    "manifest.json": JSON.stringify(info, null, 2),
    "model.onnx": Bun.file(join(dir, "model.onnx")),
    "infer.py": infer,
    "example.npy": numpy(synthetic(info.shape), info.shape),
    "requirements.txt": `numpy==${info.versions.numpy}\nonnxruntime==${info.versions.onnxruntime}\n`,
    "README.md": readme(info, name),
  }
  for (const name of ["__init__.py", "data/__init__.py", "data/features.py", "data/signals.py"])
    entries[`batteryland_compute/${name}`] = await readFile(join(computeDir, "batteryland_compute", name), "utf8")
  const items = Object.entries(entries).map(([name, input]) => ({ name, input, lastModified: Date.now(), mode: 0o600 }))
  return new Response(makeZip(items, { compress: true })).bytes()
}

/** Imports and exports run as deeplatform experiments and share the same digest-checked registry. */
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

  async export(id: string, options: ExportOptions) {
    const { run, weights, epoch } = await source(this.db, id, runDirectory(this.dataDir, id))
    if (run.config.extensions?.model?.digest !== options.trusted_model_sha256)
      throw new UserError("导出自定义模型需要确认信任归档的源码版本。", 409)
    const precision = options.precision ?? "fp32"
    const key = fingerprint(["export.v3", precision, id, weights.digest, modelVersion, featureVersion])
    const found = previous(this.db, key)
    if (found) return getModel(this.db, found)
    const suffix = ` · ${run.config.model} · 第 ${epoch} 轮 · ${precision.toUpperCase()}`
    const title =
      run.name
        .slice(0, Math.max(1, 80 - suffix.length))
        .replace(/\p{Cs}/gu, "")
        .trimEnd() + suffix
    return queueModel(this.db, crypto.randomUUID(), title, key, id, "checkpoint", precision)
  }

  async upload(name: string, bytes: ArrayBuffer) {
    if (!name.trim() || name.length > 80 || /\p{Cc}/u.test(name))
      throw new UserError("模型名称应为 1 至 80 个字符。", 422)
    if (!bytes.byteLength || bytes.byteLength > maxModelBytes)
      throw new UserError("请上传 1 GiB 以内的非空 ONNX 文件。", 413)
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

  /**
   * 导出实验的配置：模型结构取自那次运行绑定的配置（包括上传的模型组件），
   * 权重指向它实验目录里的 checkpoint/，输入形状与模型的观察窗口和采样点一致。
   */
  private async writeExport(asset: ModelAsset, dir: string) {
    if (!asset.sourceId) throw new UserError("模型缺少权重来源。", 409)
    const base = runDirectory(this.dataDir, asset.sourceId)
    const spec = await source(this.db, asset.sourceId, base)
    const bound = parseDocument(await readFile(join(base, "config.yaml"), "utf8"))
    const model = bound.get("model", true)
    if (!model) throw new UserError("运行目录的配置里没有模型结构。", 409)
    const param = (name: string, fallback: number) => {
      const value = bound.getIn(["model", "params", name])
      return typeof value === "number" ? value : fallback
    }
    const cycles = param("early_cycle_threshold", spec.run.config.early_cycles)
    const points = param("charge_discharge_length", spec.run.config.points_per_cycle)
    const experiment = join(dir, "experiment")
    await mkdir(experiment, { mode: 0o700 })
    const doc = new Document()
    doc.setIn(["mate"], {
      seed: 0,
      device: "cpu",
      experiment: "export",
      pretrain_path: join(base, "checkpoint"),
      epoch: spec.epoch,
      cycles,
      points,
    })
    doc.setIn(["task"], {
      type: "ExportONNX",
      params: { cycles: "@cycles", points: "@points", precision: asset.precision },
    })
    doc.set("model", model)
    await writeFile(join(experiment, "config.yaml"), doc.toString({ lineWidth: 0 }), { flag: "wx", mode: 0o600 })
    const components = join(base, "components")
    return { ...spec, cycles, points, experiment, components: existsSync(components) ? components : undefined }
  }

  /** 在一个临时的实验目录里运行平台的任务，返回它写出的清单。 */
  private async platform(
    env: ComputeEnvironment,
    experiment: string,
    file: string,
    signal: AbortSignal,
    components?: string,
  ) {
    await runExperiment(
      env,
      experiment,
      "",
      signal,
      () => {},
      async () => {},
      components,
    )
    return JSON.parse(await readFile(join(experiment, file), "utf8")) as PlatformManifest
  }

  async process(id: string, env: ComputeEnvironment, signal: AbortSignal) {
    const dir = assetPath(this.dataDir, id)
    const asset = getModel(this.db, id)
    const exporting = asset.origin === "export"
    const label = `${exporting ? "模型导出" : "模型检查"}「${asset.displayName}」`
    this.logs.write("compute", "info", `${label}已开始。`)
    try {
      updateModel(this.db, id, "preparing", "正在准备 deeplatform 和 ONNX 依赖。")
      await env.prepare(signal)
      signal.throwIfAborted()
      if (exporting) await mkdir(dir, { mode: 0o700 })
      if ((await realpath(dir)) !== dir) throw new UserError("模型目录位置已变化。", 409)
      let info: ModelManifest
      if (exporting) {
        const spec = await this.writeExport(asset, dir)
        updateModel(this.db, id, "preparing", "deeplatform 正在转换 ONNX 并核对 CPU 输出。")
        const platform = await this.platform(env, spec.experiment, "export/manifest.json", signal, spec.components)
        await copyFile(join(spec.experiment, "export", "model.onnx"), join(dir, "model.onnx"))
        const model = await inspect(dir, "model.onnx", { digest: true })
        info = {
          format: "batteryland.eol.onnx.v1",
          edge_device_type: "cpu",
          target_task_type: "eol",
          modelSha256: platform.modelSha256,
          shape: platform.shape,
          preprocessing: featureVersion,
          input: platform.input,
          output: platform.output,
          reference: platform.reference,
          maxAbsoluteError: platform.maxAbsoluteError,
          precision: platform.precision,
          floatBytes: platform.floatBytes,
          quantizedOperators: platform.quantizedOperators,
          floatMaxAbsoluteError: platform.floatMaxAbsoluteError,
          sourceReference: platform.sourceReference,
          versions: platform.versions,
          benchmark: platform.benchmark,
          weightsSha256: spec.weights.digest,
          epoch: spec.epoch,
          runId: spec.run.id,
          checkpoint: "checkpoint",
          model: spec.run.config.model,
        }
        validate(info, model.digest ?? "")
        if (
          info.precision !== asset.precision ||
          info.runId !== spec.run.id ||
          info.epoch !== spec.epoch ||
          info.shape[1] !== spec.cycles ||
          info.shape[3] !== spec.points ||
          !Number.isFinite(info.maxAbsoluteError) ||
          (info.precision === "int8" ? !info.quantizedOperators : info.quantizedOperators !== 0)
        )
          throw new UserError("导出的模型与来源运行不匹配。", 409)
        await writeFile(join(dir, "manifest.json"), JSON.stringify(info, null, 2), { flag: "wx", mode: 0o600 })
        updateModel(this.db, id, "preparing", "正在生成 CPU 推理包。")
        signal.throwIfAborted()
        await writeFile(join(dir, "cpu.zip"), await bundle(dir, info, spec.run.name, this.computeDir), {
          flag: "wx",
          mode: 0o600,
        })
      } else {
        const experiment = join(dir, "experiment")
        await mkdir(experiment, { mode: 0o700 })
        const doc = new Document()
        doc.setIn(["mate"], { seed: 0, device: "cpu", experiment: "check" })
        doc.setIn(["task"], { type: "CheckONNX", params: { directory: dir } })
        await writeFile(join(experiment, "config.yaml"), doc.toString({ lineWidth: 0 }), { flag: "wx", mode: 0o600 })
        updateModel(this.db, id, "preparing", "deeplatform 正在检查 ONNX 结构和 CPU 输出。")
        const platform = await this.platform(env, experiment, "check.json", signal)
        const model = await inspect(dir, "model.onnx", { digest: true })
        // 上传时以文件摘要作为登记标识
        const uploaded = this.db
          .query<{ signature: string }, [string]>("SELECT signature FROM model_assets WHERE id=?")
          .get(id)
        if (!uploaded || model.digest !== uploaded.signature || platform.modelSha256 !== model.digest)
          throw new UserError("上传的文件已变化，请重新选择。", 409)
        info = {
          format: "batteryland.eol.onnx.v1",
          edge_device_type: "cpu",
          target_task_type: "eol",
          modelSha256: platform.modelSha256,
          shape: platform.shape,
          preprocessing: featureVersion,
          input: platform.input,
          output: platform.output,
          reference: platform.reference,
          versions: platform.versions,
          benchmark: platform.benchmark,
        }
        validate(info, model.digest ?? "")
        await writeFile(join(dir, "manifest.json"), JSON.stringify(info, null, 2), { flag: "wx", mode: 0o600 })
      }
      signal.throwIfAborted()
      const files: ModelAsset["files"] = []
      for (const name of modelFiles) {
        if (name === "cpu.zip" && !exporting) continue
        files.push(await inspect(dir, name, { digest: true }))
      }
      updateModel(this.db, id, "ready", exporting ? "已核对 CPU 数值并生成推理包。" : "ONNX 结构和 CPU 试运行通过。", {
        manifest: info,
        files,
      })
      this.logs.write("compute", "info", `${label}已完成。`)
    } catch (error) {
      if (signal.aborted && signal.reason?.message === "cancelled") {
        updateModel(this.db, id, "cancelled", "模型任务已取消。")
        this.logs.write("compute", "warn", `${label}已取消。`)
      } else if (signal.aborted) this.interrupt(id)
      else {
        if (!(error instanceof UserError)) console.error(error)
        updateModel(
          this.db,
          id,
          "failed",
          error instanceof UserError ? error.message : "模型操作失败，请核对文件、磁盘和计算环境。",
        )
        this.logs.write("compute", "error", `${label}失败，详见模型记录。`)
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
      // 平台任务的实验目录只是过程文件
      await rm(join(dir, "experiment"), { recursive: true, force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        this.logs.write("compute", "warn", `模型 ${id.slice(0, 8)} 的临时目录未能清理。`)
    }
  }
}
