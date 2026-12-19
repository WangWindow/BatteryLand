import type { Database } from "bun:sqlite"
import { featureVersion, modelVersion } from "../../contracts/compute/training"
import { modelMismatch } from "../../contracts/compute/transfer"
import type { WeightEvaluation } from "../../contracts/http/experiments"
import type { Artifact } from "../../contracts/http/runs"
import type { SourceModel, WeightRef } from "../../contracts/http/transfer"
import { needsScale, sourceLabel } from "../../contracts/http/weights"
import { UserError } from "../errors"
import { registeredWeights } from "./weightCatalog"

interface SourceRow extends Omit<SourceModel, "config" | "weights"> {
  config: string
  artifacts: string
  mean: number | null
  scale: number | null
  bestEpoch: number | null
  epoch: number
}

/** The same compatible snapshots back evaluation, deployment and migration. */
export function trainedModels(db: Database, id?: string, baselines = false, includeInactive = false): SourceModel[] {
  const rows = db
    .query<
      SourceRow,
      [string, string, string | null]
    >(`SELECT r.id,r.number,r.name,r.config,r.artifacts,r.best_epoch AS bestEpoch,r.epoch,r.label_mean AS mean,r.label_scale AS scale,
    coalesce(d.original_name,d.name) AS dataset,v.version,s.version AS split FROM runs r JOIN split_versions s ON r.split_id=s.id
      JOIN dataset_versions v ON s.version_id=v.id JOIN datasets d ON v.dataset_id=d.id
    WHERE r.state='succeeded' AND ${baselines ? "r.trial IS NULL AND r.clients IS NULL AND" : ""} r.epoch>0
      AND json_extract(r.environment,'$.features')=?1 AND json_extract(r.environment,'$.model')=?2
      AND (?3 IS NULL OR r.id=?3) ORDER BY r.number DESC`)
    .all(featureVersion, modelVersion, id ?? null)
  const archived = rows.map(({ config, artifacts, epoch, bestEpoch, mean, scale, ...source }) => {
    const files: Artifact[] = JSON.parse(artifacts)
    const weights: WeightRef[] = []
    for (const file of files) {
      if (file.name === "best.npz" && bestEpoch) weights.push({ ...file, name: file.name, epoch: bestEpoch })
      if (file.name === "last.npz") weights.push({ ...file, name: file.name, epoch })
      // 平台把最佳模型（没有验证组时是末轮）保存在 checkpoint/ 下
      if (file.name === "checkpoint/model.safetensors")
        weights.push({ ...file, name: "checkpoint", epoch: bestEpoch ?? epoch })
    }
    const labels = mean !== null && scale !== null && scale > 0 ? { mean, scale } : undefined
    return { ...source, config: JSON.parse(config), weights, labels }
  })
  return [...registeredWeights(db, id, includeInactive), ...archived]
}

export function resolveWeight(db: Database, config: WeightEvaluation) {
  const source = trainedModels(db, config.weight_run_id)[0]
  const weight = source?.weights.find((item) => item.name === config.checkpoint && item.digest === config.model_sha256)
  if (!source || !weight) throw new UserError("没有找到与配置摘要一致的训练权重。请从模型库重新选择。", 422)
  if (needsScale(source)) throw new UserError("此权重缺少标签缩放参数，只能用于微调。", 422)
  const mismatch = modelMismatch(config, source)
  if (mismatch) throw new UserError(mismatch, 422)
  const shape = source.config
  if (
    config.model !== shape.model ||
    config.early_cycles !== shape.early_cycles ||
    config.points_per_cycle !== shape.points_per_cycle
  )
    throw new UserError(
      `${sourceLabel(source)} 的权重需要 ${shape.model} 和 [1, ${shape.early_cycles}, 3, ${shape.points_per_cycle}] 输入。请恢复原模型和特征配置。`,
      422,
    )
  return { source, weight }
}
