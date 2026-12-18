import type { Extensions } from "../http/components"
import type { ExperimentConfig, Partition } from "../http/experiments"
import type { SourceModel, TransferConfig, TransferMethod, Trial, WeightRef } from "../http/transfer"
import { needsScale } from "../http/weights"

/** Model arguments are mappings. Reordering their keys in YAML does not change the model. */
function modelSignature(extensions?: Extensions) {
  return JSON.stringify(extensions?.model, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  )
}
export function modelMismatch(config: { extensions?: Extensions }, source: SourceModel) {
  if (modelSignature(config.extensions) !== modelSignature(source.config.extensions)) {
    return "模型源码版本或构造参数与权重不一致，请在组件库恢复原版本，并使用权重关联的参数。"
  }
}

const architecture = [
  "model",
  "points_per_cycle",
  "width",
  "inner_width",
  "cycle_layers",
  "sequence_layers",
  "attention_heads",
  "dropout",
] as const
/** Records beyond the observation cutoff never enter feature extraction. The source head keeps its original width. */
export function sourceMismatch(config: TransferConfig, source: SourceModel) {
  const mismatch = modelMismatch(config, source)
  if (mismatch) return mismatch
  const expected = source.config.early_cycles
  if ((config.source_cycles ?? config.early_cycles) !== expected)
    return `源模型按 ${expected} 条记录训练。请将 source_cycles 设为 ${expected}，用 early_cycles 调整观察截止点。`
  const field = architecture.find((key) => config[key] !== source.config[key])
  if (field) return `参数 ${field} 与源模型不一致，请保持网络结构和每圈采样点数不变。`
}
/** Whole-window analyses keep their original lookup key, including reports saved before cutoffs existed. */
export function shortenedWindow(config: TransferConfig) {
  if (config.source_cycles !== undefined && config.early_cycles < config.source_cycles) return config.early_cycles
}

export const methodName: Record<TransferMethod, string> = {
  direct: "源模型直接预测",
  scratch: "目标域从头训练",
  head: "只训练预测头",
  full: "全量微调",
  staged: "先训练预测头再全量微调",
}

export function isTransfer(config?: ExperimentConfig): config is TransferConfig {
  return !!config && "source_run_id" in config && !!config.source_run_id
}
export function transferConfig(source: SourceModel, weights: WeightRef, target: Partition) {
  const config: TransferConfig = {
    ...source.config,
    device: "auto",
    dataset_version_id: target.versionId,
    split_id: target.id,
    source_run_id: source.id,
    source_cycles: source.config.early_cycles,
    source_checkpoint: weights.name,
    source_sha256: weights.digest,
    target_train_sizes: [target.counts.train],
    transfer_strategies: ["full"],
    head_epochs: 0,
    seed_repeats: 1,
  }
  return config
}

export const maxSeedRepeats = 5

export function transferSeeds(config: Pick<TransferConfig, "seed" | "seed_repeats">) {
  return Array.from({ length: config.seed_repeats ?? 1 }, (_, i) => config.seed + i)
}

export function transferRunCount(config: TransferConfig, source?: SourceModel) {
  return (
    Number(!needsScale(source)) +
    transferSeeds(config).length * config.target_train_sizes.length * (1 + config.transfer_strategies.length)
  )
}

/** One fixed source prediction. Each repetition owns a matched control at every sample size. */
export function trials(config: TransferConfig, series: string, source: SourceModel) {
  const reference = { series, sourceNumber: source.number, ...(source.external ? { imported: true } : {}) }
  const records: Trial[] = needsScale(source)
    ? []
    : [{ ...reference, method: "direct", trainCount: 0, seed: config.seed }]
  const sizes = [...config.target_train_sizes].sort((a, b) => a - b)
  for (const trainCount of sizes) {
    for (const seed of transferSeeds(config)) {
      const trial = { ...reference, trainCount, seed }
      records.push({ ...trial, method: "scratch" })
      for (const method of config.transfer_strategies) records.push({ ...trial, method })
    }
  }
  return records
}
