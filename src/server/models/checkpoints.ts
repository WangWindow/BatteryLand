import type { Database } from "bun:sqlite"
import { stat } from "node:fs/promises"
import { join } from "node:path"
import { featureVersion, modelVersion } from "../../contracts/compute/training"
import { modelMismatch } from "../../contracts/compute/transfer"
import { isEvaluation, type WeightEvaluation } from "../../contracts/http/experiments"
import type { SourceModel } from "../../contracts/http/transfer"
import { UserError } from "../errors"
import { fileDigest } from "../runs/outcome"
import { report } from "../runs/records"
import { runDirectory } from "../storage/artifacts"

interface SourceRow extends Omit<SourceModel, "config" | "weights" | "labels" | "clients"> {
  epoch: number
}

/**
 * 可用作已有权重的运行：成功、有轮次，并且实验目录里有 deeplatform 保存的 checkpoint/。
 * 权重的摘要取自 model.safetensors，文件没有变化时复用上一次的结果。
 */
export async function trainedModels(
  db: Database,
  dataDir: string,
  id?: string,
  baselines = false,
): Promise<SourceModel[]> {
  const rows = db
    .query<
      SourceRow,
      [string, string, string | null]
    >(`SELECT r.id,r.number,r.name,r.epoch,r.created_at AS createdAt,s.name AS splitName,
    coalesce(d.original_name,d.name) AS dataset,v.version,s.version AS split FROM runs r JOIN split_versions s ON r.split_id=s.id
      JOIN dataset_versions v ON s.version_id=v.id JOIN datasets d ON v.dataset_id=d.id
    WHERE r.state='succeeded' AND ${baselines ? "r.trial IS NULL AND r.clients IS NULL AND" : ""} r.epoch>0
      AND json_extract(r.environment,'$.features')=?1 AND json_extract(r.environment,'$.model')=?2
      AND (?3 IS NULL OR r.id=?3) ORDER BY r.number DESC`)
    .all(featureVersion, modelVersion, id ?? null)
  const found: SourceModel[] = []
  for (const row of rows) {
    const dir = runDirectory(dataDir, row.id)
    const model = join(dir, "checkpoint", "model.safetensors")
    const bytes = (await Bun.file(model).exists()) ? (await stat(model)).size : 0
    if (!bytes) continue
    const { epoch, ...source } = row
    const run = await report(db, row.id, dir)
    if (isEvaluation(run.config)) continue
    const labels =
      run.mean !== null && run.scale !== null && run.scale > 0 ? { mean: run.mean, scale: run.scale } : undefined
    found.push({
      ...source,
      config: run.config,
      ...(run.clients.length ? { clients: run.clients } : {}),
      labels,
      weights: [{ name: "checkpoint", digest: (await fileDigest(model)) ?? "", bytes, epoch: run.bestEpoch ?? epoch }],
    })
  }
  return found
}

export async function resolveWeight(db: Database, dataDir: string, config: WeightEvaluation) {
  const source = (await trainedModels(db, dataDir, config.weight_run_id))[0]
  const weight = source?.weights.find((item) => item.name === config.checkpoint && item.digest === config.model_sha256)
  if (!source || !weight) throw new UserError("没有找到与配置摘要一致的训练权重。请从模型库重新选择。", 422)
  const mismatch = modelMismatch(config, source)
  if (mismatch) throw new UserError(mismatch, 422)
  const shape = source.config
  if (
    config.model !== shape.model ||
    config.early_cycles !== shape.early_cycles ||
    config.points_per_cycle !== shape.points_per_cycle
  )
    throw new UserError(
      `${source.name} 的权重需要 ${shape.model} 和 [1, ${shape.early_cycles}, 3, ${shape.points_per_cycle}] 输入。请恢复原模型和特征配置。`,
      422,
    )
  return { source, weight }
}
