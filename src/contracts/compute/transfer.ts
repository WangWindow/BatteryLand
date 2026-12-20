import type { Extensions } from "../http/components"
import type { ExperimentConfig } from "../http/experiments"
import {
  type ControlMethod,
  controlMethods,
  type SourceModel,
  type TransferConfig,
  type TransferMethod,
  type Trial,
} from "../http/transfer"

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
  return transferSeeds(config).length * (config.target_train_sizes?.length ?? 1) * config.transfer_strategies.length
}

export function isControl(trial?: Trial | null): trial is Trial & { method: ControlMethod } {
  return !!trial && controlMethods.some((key) => trial.method === key)
}

/** 直接预测共用目标测试组。从头训练必须与选中微调使用相同的电芯数和随机种子。 */
export function controlTrial(main: Trial, method: ControlMethod, seed: number): Trial {
  return method === "direct"
    ? { series: main.series, sourceNumber: main.sourceNumber, method, trainCount: 0, seed }
    : { ...main, method, seed: main.seed ?? seed }
}

export function matchesControl(item: Trial | null, expected: Trial, seed: number) {
  return (
    item?.series === expected.series &&
    item.method === expected.method &&
    (item.method === "direct" ||
      (item.trainCount === expected.trainCount && (item.seed ?? seed) === (expected.seed ?? seed)))
  )
}

/** 这里只展开配置明确要求的微调组合。对照由用户在微调结束后单独发起。 */
export function trials(config: TransferConfig, series: string, source: SourceModel, available: number) {
  const reference = { series, sourceNumber: source.number }
  const records: Trial[] = []
  const sizes = transferSizes(config, available).toSorted((a, b) => a - b)
  for (const trainCount of sizes) {
    for (const seed of transferSeeds(config)) {
      const trial = { ...reference, trainCount, seed }
      for (const method of config.transfer_strategies) records.push({ ...trial, method })
    }
  }
  return records
}
