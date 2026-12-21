import type { Database } from "bun:sqlite"
import { join } from "node:path"
import { legacyFeatureVersion, modelVersion } from "../../contracts/compute/training"
import { weightMismatch } from "../../contracts/compute/transfer"
import { isEvaluation, type WeightEvaluation } from "../../contracts/http/experiments"
import type { SourceModel } from "../../contracts/http/transfer"
import { UserError } from "../errors"
import { checkpointEpoch, fileDigest, outcome, scalers } from "../runs/outcome"
import { runConfig } from "../runs/rows"
import { runDirectory } from "../storage/artifacts"
import { importedModels } from "./imported"

interface SourceRow extends Omit<SourceModel, "config" | "weights" | "labels" | "clients"> {
  epoch: number
  clients: string | null
  config: string
  yaml: string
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
    >(`SELECT r.id,r.number,r.name,r.epoch,r.clients,r.config,r.yaml,r.created_at AS createdAt,s.name AS splitName,
    coalesce(d.original_name,d.name) AS dataset,v.version,s.version AS split FROM runs r JOIN split_versions s ON r.split_id=s.id
      JOIN dataset_versions v ON s.version_id=v.id JOIN datasets d ON v.dataset_id=d.id
    WHERE r.state='succeeded' AND ${baselines ? "r.trial IS NULL AND r.clients IS NULL AND" : ""} r.epoch>0
      AND json_extract(r.environment,'$.features')=coalesce(json_extract(r.config,'$.platform.factory.preprocessing'),?1)
      AND json_extract(r.environment,'$.model')=?2
      AND (?3 IS NULL OR r.id=?3) ORDER BY r.number DESC`)
    .all(legacyFeatureVersion, modelVersion, id ?? null)
  const found = importedModels(db, id)
  for (const row of rows) {
    const dir = runDirectory(dataDir, row.id)
    const model = join(dir, "checkpoint", "model.safetensors")
    const file = Bun.file(model)
    if (!(await file.exists()) || !file.size) continue
    const { epoch, clients, config, yaml, ...source } = row
    const network = runConfig({ config, yaml })
    if (isEvaluation(network)) continue
    const participants: SourceModel["clients"] = clients ? JSON.parse(clients) : undefined
    const [digest, labels, result] = await Promise.all([fileDigest(model), scalers(dir), outcome(dir)])
    if (!digest) continue
    const bestEpoch = await checkpointEpoch(dir, result)
    found.push({
      ...source,
      config: network,
      ...(participants?.length ? { clients: participants } : {}),
      labels: labels ?? undefined,
      weights: [{ name: "checkpoint", digest, bytes: file.size, epoch: bestEpoch ?? epoch }],
    })
  }
  return found
}

export async function resolveWeight(db: Database, dataDir: string, config: WeightEvaluation) {
  const source = (await trainedModels(db, dataDir, config.weight_run_id))[0]
  const weight = source?.weights.find((item) => item.name === config.checkpoint && item.digest === config.model_sha256)
  if (!source || !weight) throw new UserError("没有找到与配置摘要一致的训练权重。请从模型库重新选择。", 422)
  const mismatch = weightMismatch(config, source)
  if (mismatch) throw new UserError(mismatch, 422)
  return { source, weight }
}
