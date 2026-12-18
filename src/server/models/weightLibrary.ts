import type { Database } from "bun:sqlite"
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { maxModelBytes } from "../../contracts/http/models"
import {
  architectureKeys,
  type SourceNetwork,
  type UploadWeight,
  weightFileHint,
  weightFormat,
} from "../../contracts/http/weights"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"
import type { ComputeEnvironment } from "../runtime/environments"
import { runStep } from "../runtime/steps"
import { inspect, storeArtifact, weightDirectory } from "../storage/artifacts"
import type { JobFiles } from "../storage/jobs"
import { availableBytes } from "../storage/paths"
import { trainedModels } from "./checkpoints"
import { addWeight, finishWeight, type RegisteredWeight, registeredWeight } from "./weightCatalog"

export async function originalWeight(root: string, item: RegisteredWeight) {
  const path = join(weightDirectory(root, item.id), "original")
  if ((await realpath(path).catch(() => "")) !== path) throw new UserError("找不到权重原文件。", 409)
  const file = Bun.file(path)
  if (
    file.size !== item.external.bytes ||
    new Bun.CryptoHasher("sha256").update(await file.arrayBuffer()).digest("hex") !== item.external.digest
  )
    throw new UserError("权重文件校验失败，请核对存储目录。", 409)
  return file
}

function network(db: Database, input: UploadWeight): SourceNetwork {
  const spec = input.architecture
  if (spec.model === "CPTransformer" && spec.width % spec.attention_heads !== 0)
    throw new UserError("隐藏维度应能被注意力头数整除。")
  if (input.normalization === "scaled" && (input.mean === undefined || input.scale === undefined))
    throw new UserError("请填写原始标签的均值和标准差。")
  if (input.origin) {
    const item = trainedModels(db, input.origin, true)[0]
    if (!item || item.external) throw new UserError("未找到对应基线训练。", 404)
    if (item.config.extensions?.model)
      throw new UserError("外部权重登记只支持内置网络。自定义模型请直接选用训练记录中的权重。", 422)
    if (architectureKeys.some((k) => item.config[k] !== spec[k]) || spec.model !== item.config.model)
      throw new UserError("与来源运行的输入或模型参数不一致，请重新载入。", 409)
    return { ...item.config, device: "auto" }
  }
  return {
    schema_version: 1,
    target_task_type: "eol",
    device: "auto",
    ...spec,
    seed: 42,
    epochs: 20,
    batch_size: 8,
    learning_rate: 0.001,
    mc_samples: 0,
  }
}

export class WeightLibrary {
  constructor(
    private db: Database,
    private root: string,
    private logs: SystemLog,
    private jobs: JobFiles,
  ) {}

  async open() {
    const path = join(this.root, "weights")
    await mkdir(path, { recursive: true, mode: 0o700 })
    if ((await realpath(path)) !== path) throw new Error("不允许将权重目录链接到其他位置。")
    this.interrupt()
  }

  interrupt() {
    this.db.run(
      "UPDATE weight_assets SET state='interrupted',message='权重检查已中断，请重新导入。',finished_at=? WHERE finished_at IS NULL",
      [Date.now()],
    )
  }

  async upload(input: UploadWeight, file: File) {
    if (!file.size || file.size > maxModelBytes || !weightFormat(file.name)) throw new UserError(weightFileHint)
    if ((await availableBytes(this.root)) < file.size * 3) throw new UserError("权重目录可用空间不足。", 507)
    const id = crypto.randomUUID()
    const dir = weightDirectory(this.root, id)
    const bytes = await file.arrayBuffer()
    const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
    await mkdir(dir, { mode: 0o700 })
    try {
      await writeFile(join(dir, "original"), new Uint8Array(bytes), { flag: "wx", mode: 0o600 })
      const known = this.db
        .query<{ id: string }, [string]>(`SELECT r.id FROM runs r,json_each(r.artifacts) a
       WHERE json_extract(a.value,'$.digest')=? AND r.state='succeeded' AND r.trial IS NULL AND r.clients IS NULL LIMIT 1`)
        .get(digest)
      if (known && input.origin && known.id !== input.origin) throw new UserError("上传的权重与所选来源不一致。", 409)
      const bound = known ? { ...input, origin: known.id } : input
      const item = addWeight(this.db, id, bound, file.name, file.size, digest, network(this.db, bound))
      this.logs.write("compute", "info", `权重 W${item.number} 已加入检查队列。`)
      return item
    } catch (error) {
      await rm(dir, { recursive: true, force: true })
      throw error
    }
  }

  async process(id: string, environment: ComputeEnvironment, signal: AbortSignal, gpu?: string, index?: number) {
    const item = registeredWeight(this.db, id)
    const { file, normalization, mean, scale } = item.external
    this.db.run(
      "UPDATE weight_assets SET state='preparing',device=?,message='正在校验文件、模型参数和 CUDA 输出。' WHERE id=?",
      [index === undefined ? null : `cuda:${index}`, id],
    )
    try {
      if (!gpu) throw new UserError("需要可用的 NVIDIA 显卡检查权重。", 409)
      const dir = await this.jobs.create(id)
      const original = await originalWeight(this.root, item)
      await environment.prepare(signal)
      if (weightFormat(file) === "safetensors") environment.requireExtra("weights")
      await Bun.write(join(dir, "original"), original)
      await writeFile(
        join(dir, "request.json"),
        JSON.stringify({
          config: item.config,
          normalization,
          mean,
          scale,
          format: weightFormat(file),
        }),
      )
      await runStep(environment, dir, "weights", signal, gpu)
      const checked = JSON.parse(await readFile(join(dir, "checked.json"), "utf8"))
      if (
        normalization !== "finetune" &&
        (!Number.isFinite(checked.mean) || !(checked.scale > 0) || !Number.isFinite(checked.scale))
      )
        throw new UserError("标签缩放参数无效。", 422)
      const weight = await inspect(dir, "last.npz")
      await storeArtifact(dir, weightDirectory(this.root, id), "last.npz")
      signal.throwIfAborted()
      finishWeight(this.db, id, "ready", "已通过结构、权重和 CUDA 试运行检查。", {
        weight: { ...weight, epoch: 0 },
        mean: checked.mean,
        scale: checked.scale,
      })
      this.logs.write("compute", "info", `权重 W${item.number} 已就绪。`)
    } catch (error) {
      const message = signal.aborted
        ? "权重检查已停止。"
        : error instanceof UserError
          ? error.message
          : "权重处理失败，请检查计算环境和可用空间。"
      finishWeight(this.db, id, signal.aborted ? "cancelled" : "failed", message)
      this.logs.write("compute", signal.aborted ? "warn" : "error", `权重 W${item.number} · ${message}`)
    }
  }
}
