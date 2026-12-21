import type { Database } from "bun:sqlite"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { onnxIssue } from "../../contracts/compute/onnx"
import type { InferenceConfig } from "../../contracts/http/experiments"
import { UserError } from "../errors"
import { fileDigest } from "../runs/outcome"
import { inspect } from "../storage/artifacts"
import { assetPath, getModel } from "./catalog"

/** Pin both the graph and its preprocessing metadata. Never load the source checkpoint or model code. */
export function bindGraph(db: Database, config: InferenceConfig): InferenceConfig {
  const asset = getModel(db, config.model_asset_id)
  const issue = onnxIssue(asset, config)
  const info = asset.manifest
  const manifest = asset.files.find((f) => f.name === "manifest.json")
  if (issue || !info || !manifest || !config.platform)
    throw new UserError(issue ?? "请从模型库重新配置 ONNX 评估实验。", 422)
  const { factory } = config.platform
  return {
    ...config,
    model_sha256: info.modelSha256,
    manifest_sha256: manifest.digest,
    precision: info.precision,
    export_model: info.model,
    platform: {
      ...config.platform,
      factory: { ...factory, preprocessing: info.preprocessing, channels: info.channels },
    },
  }
}

/** Validate before enqueueing and again on the isolated copies consumed by the worker. */
export async function resolveGraph(db: Database, dataDir: string, config: InferenceConfig) {
  const asset = getModel(db, config.model_asset_id)
  const issue = onnxIssue(asset, config)
  if (issue || !asset.sourceId) throw new UserError(issue ?? "ONNX 来源实验已不可用。", 422)
  const root = assetPath(dataDir, asset.id)
  const files = []
  for (const [name, digest] of [
    ["model.onnx", config.model_sha256],
    ["manifest.json", config.manifest_sha256],
  ] as const) {
    const item = asset.files.find((f) => f.name === name)
    const file = await inspect(root, name).catch(() => undefined)
    const path = join(root, name)
    if (!item || !digest || item.digest !== digest || file?.bytes !== item.bytes || (await fileDigest(path)) !== digest)
      throw new UserError(`模型文件 ${name} 缺失或内容已变化，请从训练权重重新导出。`, 409)
    files.push({ name, path, digest })
  }
  return { sourceId: asset.sourceId, files }
}

export async function stageGraph(graph: Awaited<ReturnType<typeof resolveGraph>>, dir: string, signal: AbortSignal) {
  const target = join(dir, "pretrain")
  await mkdir(target, { mode: 0o700 })
  for (const { name, path, digest } of graph.files) {
    signal.throwIfAborted()
    const dest = join(target, name)
    await Bun.write(dest, Bun.file(path))
    if ((await fileDigest(dest)) !== digest) throw new UserError(`复制时 ${name} 已变化，请重新核对模型。`, 409)
  }
  return target
}
