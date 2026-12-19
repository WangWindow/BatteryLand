import { type ModelName, models, type NetworkConfig, numberFields, numericKeys } from "../../http/experiments"

const defaults = Object.fromEntries(numericKeys.map((key) => [key, numberFields[key].initial])) as Record<
  keyof typeof numberFields,
  number
>
const base = { schema_version: 1, target_task_type: "eol", device: "auto" } as const

/** 工作台默认的数值参数，供不经过 YAML 的计算（如随机初始化的网络）使用。 */
export function baseline(model: ModelName = models[0]): NetworkConfig {
  return {
    ...base,
    ...defaults,
    components: { optimizer: "adamBuilder", weightDecay: 0, loss: "mse" },
    model,
    dataset_version_id: "",
    split_id: "",
  }
}
