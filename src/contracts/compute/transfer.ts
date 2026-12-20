import type { Extensions } from "../http/components"
import type { ExperimentConfig } from "../http/experiments"
import type { SourceModel, TransferConfig, TransferMethod, Trial } from "../http/transfer"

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
  // source_cycles 来自 model.params.early_cycle_threshold，目标窗口来自 datafactory.params.early_cycle_threshold
  if ((config.source_cycles ?? config.early_cycles) !== expected)
    return `源模型按 ${expected} 条记录训练。请把 model.params.early_cycle_threshold 保持为 ${expected}，只缩短 datafactory.params.early_cycle_threshold 来调整观察窗口。`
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
export const maxSeedRepeats = 5

export function sampleSizeMessage(requested: number, available: number) {
  if (!available) return "当前观察窗口下没有可用的目标域训练电芯，请缩短观察窗口或更换划分。"
  return `目标域需要 ${requested} 块训练电芯，当前窗口下可用 ${available} 块。请减小 target_train_sizes 或省略该项以使用全部可用电芯。`
}

export function transferSizes(config: TransferConfig, available: number) {
  return config.target_train_sizes ?? [available]
}

export function transferSeeds(config: Pick<TransferConfig, "seed" | "seed_repeats">) {
  return Array.from({ length: config.seed_repeats ?? 1 }, (_, i) => config.seed + i)
}

export function transferRunCount(config: TransferConfig) {
  // 一次源模型的直接预测，加上每个样本量和种子的对照组与微调
  return (
    1 +
    transferSeeds(config).length * (config.target_train_sizes?.length ?? 1) * (1 + config.transfer_strategies.length)
  )
}

/** One fixed source prediction. Each repetition owns a matched control at every sample size. */
export function trials(config: TransferConfig, series: string, source: SourceModel, available: number) {
  const reference = { series, sourceNumber: source.number }
  const records: Trial[] = [{ ...reference, method: "direct", trainCount: 0, seed: config.seed }]
  const sizes = transferSizes(config, available).toSorted((a, b) => a - b)
  for (const trainCount of sizes) {
    for (const seed of transferSeeds(config)) {
      const trial = { ...reference, trainCount, seed }
      records.push({ ...trial, method: "scratch" })
      for (const method of config.transfer_strategies) records.push({ ...trial, method })
    }
  }
  return records
}
