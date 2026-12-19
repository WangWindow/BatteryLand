import type { Database } from "bun:sqlite"
import { sourceMismatch } from "../../contracts/compute/transfer"
import type { TransferConfig } from "../../contracts/http/transfer"
import { UserError } from "../errors"
import { trainedModels } from "../models/checkpoints"
import { overlaps, weightSources } from "./lineage"

/** Only standalone baselines can act as transfer sources. */
export function sourceModels(db: Database, dataDir: string, id?: string) {
  return trainedModels(db, dataDir, id, true)
}

export async function resolveSource(db: Database, dataDir: string, config: TransferConfig) {
  const source = (await sourceModels(db, dataDir, config.source_run_id))[0]
  if (!source) throw new UserError("源运行必须是已成功归档且与当前版本兼容的基线训练。", 422)
  const weight = source.weights.find((w) => w.name === config.source_checkpoint && w.digest === config.source_sha256)
  if (!weight) throw new UserError("源权重或摘要与归档不符，请重新选择。", 409)
  const mismatch = sourceMismatch(config, source)
  if (mismatch) throw new UserError(mismatch, 422)
  const collisions = overlaps(db, weightSources(db, source.id), config.split_id, "transfer").get(config.split_id)
  if (collisions) throw new UserError(`目标域有 ${collisions} 块电芯也出现在源域中，请按电芯身份重新划分。`, 422)
  return { source, weight }
}
