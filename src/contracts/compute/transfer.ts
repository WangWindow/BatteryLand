import type { ExperimentConfig, WeightEvaluation } from "../http/experiments"
import {
  type ControlMethod,
  controlMethods,
  type SourceModel,
  type TransferConfig,
  type TransferMethod,
  type Trial,
} from "../http/transfer"
import { definition } from "./components/catalog"
import rules from "./transfer.schema.json" with { type: "json" }

/** Model arguments are mappings. Reordering their keys in YAML does not change the model. */
function signature(value: unknown) {
  return JSON.stringify(value, (_, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  )
}

type ModelConfig = Pick<ExperimentConfig, "model" | "extensions" | "platform" | "points_per_cycle" | "early_cycles">

function modelMismatch(config: ModelConfig, source: SourceModel) {
  const prior = source.config
  if (config.model !== prior.model) return `请选择权重对应的模型 ${prior.model}。`
  if (config.extensions?.model?.digest !== prior.extensions?.model?.digest)
    return "模型源码与权重不一致，请在组件库恢复训练时的版本。"
  if (
    (config.platform && prior.platform && config.platform.factory.type !== prior.platform.factory.type) ||
    config.extensions?.datafactory?.digest !== prior.extensions?.datafactory?.digest
  )
    return `请使用训练时的数据工厂 ${prior.platform?.factory.type ?? ""}。`
  const preprocessing = prior.platform?.factory.preprocessing
  if (preprocessing && preprocessing !== config.platform?.factory.preprocessing)
    return "数据工厂的预处理版本与权重不一致，请在组件库恢复训练时的版本。"
  const current = config.platform?.modelParams ?? config.extensions?.model?.params
  const original = prior.platform?.modelParams ?? prior.extensions?.model?.params
  if (current && original) {
    const parameters = definition("model", prior.model)?.parameters
    const keys = new Set([...Object.keys(current), ...Object.keys(original)])
    for (const key of keys) {
      const fallback = parameters?.find((p) => p.name === key)?.default
      const read = (params: Record<string, unknown>) => (Object.hasOwn(params, key) ? signature(params[key]) : fallback)
      if (read(current) !== read(original)) return `model.params.${key} 与权重不一致，请恢复训练时的值。`
    }
  }
  if (prior.points_per_cycle !== config.points_per_cycle) return `权重要求每圈采样 ${prior.points_per_cycle} 点。`
}

export function weightMismatch(config: WeightEvaluation, source: SourceModel) {
  const mismatch = modelMismatch(config, source)
  if (mismatch) return mismatch
  if (source.config.early_cycles !== config.early_cycles)
    return `权重要求使用前 ${source.config.early_cycles} 条循环记录。`
}

const architecture = ["width", "inner_width", "cycle_layers", "sequence_layers", "attention_heads", "dropout"] as const
/** Records beyond the observation cutoff never enter feature extraction. The source head keeps its original width. */
export function sourceMismatch(config: TransferConfig, source: SourceModel) {
  const mismatch = modelMismatch(config, source)
  if (mismatch) return mismatch
  const expected = source.config.early_cycles
  // source_cycles 来自 model.params.early_cycle_threshold，目标窗口来自 datafactory.params.early_cycle_threshold
  if ((config.source_cycles ?? config.early_cycles) !== expected)
    return `源模型按 ${expected} 条记录训练。请把 model.params.early_cycle_threshold 保持为 ${expected}，只缩短 datafactory.params.early_cycle_threshold 来调整观察窗口。`
  // Before modelParams was recorded the only available comparison was the numeric summary.
  if (config.platform && source.config.platform) return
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
/** Each stage has its own epoch budget. Scratch controls only run the training stage. */
export function trainingEpochs(config: ExperimentConfig, trial?: Trial | null) {
  if (!("epochs" in config) || trial?.method === "direct") return 0
  const staged = trial ? trial.method === "staged" : isTransfer(config) && config.transfer_strategies.includes("staged")
  return config.epochs + (staged && isTransfer(config) ? config.head_epochs : 0)
}

export const transferFields = rules.properties
export const defaultSeedRepeats = transferFields.seed_repeats.default

export function sampleSizeMessage(requested: number, available: number) {
  if (!available) return "当前观察窗口下没有可用的目标域训练电芯，请缩短观察窗口或更换划分。"
  return `目标域需要 ${requested} 块训练电芯，当前窗口下可用 ${available} 块。请减小 target_train_sizes 或省略该项以使用全部可用电芯。`
}

export function transferSizes(config: TransferConfig, available: number) {
  return config.target_train_sizes ?? [available]
}

export function transferSeeds(config: Pick<TransferConfig, "seed" | "seed_repeats">) {
  return Array.from({ length: config.seed_repeats ?? defaultSeedRepeats }, (_, i) => config.seed + i)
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
