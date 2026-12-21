import type { Registry } from "../../http/components"
import { predictionTarget } from "../../http/datasets"
import {
  type ModelName,
  type NetworkConfig,
  numberFields,
  numericKeys,
  type WeightEvaluation,
} from "../../http/experiments"
import { definition, embeddingModels } from "./catalog"
import { modelFields } from "./compile"

const defaults = Object.fromEntries(numericKeys.map((key) => [key, numberFields[key].initial])) as Record<
  keyof typeof numberFields,
  number
>
const base = { schema_version: 1, target_task_type: predictionTarget.type, device: "auto" } as const

/** Older runs and random initializations have only the numeric summary. Use the declared constructor fields. */
export function modelParameters(
  config: NetworkConfig | WeightEvaluation,
  registry?: Registry,
): Record<string, unknown> {
  const params = config.platform?.modelParams ?? config.extensions?.model?.params
  if (params) return params
  const accepted = definition("model", config.model, registry)?.parameters
  const source =
    "source_cycles" in config && typeof config.source_cycles === "number" ? config.source_cycles : config.early_cycles
  const fields: Record<string, unknown> = {
    charge_discharge_length: config.points_per_cycle,
    early_cycle_threshold: source,
  }
  if ("width" in config) {
    for (const key of Object.keys(modelFields) as (keyof typeof modelFields)[]) fields[modelFields[key]] = config[key]
  }
  return Object.fromEntries(Object.entries(fields).filter(([name]) => accepted?.some((p) => p.name === name)))
}

/** 工作台默认的数值参数，供不经过 YAML 的计算（如随机初始化的网络）使用。 */
export function baseline(model: ModelName | undefined = embeddingModels()[0]): NetworkConfig {
  if (!model) throw new Error("DeepPlatform 缺少支持特征提取的模型。")
  return {
    ...base,
    ...defaults,
    model,
    dataset_version_id: "",
    split_id: "",
  }
}
