import { predictionTarget } from "../http/datasets"
import { type InferenceConfig, numberFields } from "../http/experiments"
import { type ModelAsset, type ModelManifest, modelSource, pointsPerCycle } from "../http/models"
import { definitions, onnxOnly } from "./components/catalog"

export interface EvaluationAsset extends ModelAsset {
  manifest: ModelManifest
}

/** Both imports and local exports require a known preprocessing contract for cell evaluation. */
export function onnxIssue(asset?: ModelAsset, config?: InferenceConfig) {
  if (asset?.state !== "ready") return "请从模型库选择已就绪的 ONNX 模型。"
  if (asset.inspection?.reason) return asset.inspection.reason
  const info = asset.manifest
  if (
    (asset.origin === "upload" ? !asset.inspection : !modelSource(asset)) ||
    !info ||
    info.format !== "deeplatform.eol.onnx.v1" ||
    info.target_task_type !== predictionTarget.type ||
    (asset.origin === "export" &&
      (!info.precision || (asset.weightId ? info.weightId !== asset.weightId : info.runId !== asset.sourceId))) ||
    (info.precision ?? null) !== asset.precision ||
    !info.targets?.length ||
    !Array.isArray(info.shape) ||
    info.shape[0] !== 1 ||
    ![4, 5].includes(info.shape.length) ||
    !info.shape.every((n) => Number.isSafeInteger(n) && n > 0) ||
    !asset.files.some((f) => f.name === "model.onnx" && f.digest === info.modelSha256) ||
    !asset.files.some((f) => f.name === "manifest.json")
  )
    return "缺少完整的模型来源或输入清单，请从训练权重重新导出。"
  const points = pointsPerCycle(info.shape)
  const { early_cycles, points_per_cycle } = numberFields
  if (info.shape[1] > early_cycles.max || points < points_per_cycle.min || points > points_per_cycle.max)
    return "模型的观察窗口或每圈采样点数超出工作台的评估范围。"
  if (!info.jsonInput) return "模型缺少训练时的输入标度，无法直接评估 BatteryLife 电芯。"
  if (!definitions("datafactory").some((f) => f.preprocessing === info.preprocessing))
    return "当前 DeepPlatform 不支持此模型的预处理版本，请核对导出环境。"
  if (!config) return
  if (config.early_cycles !== info.shape[1] || config.points_per_cycle !== pointsPerCycle(info.shape))
    return `模型需要前 ${info.shape[1]} 圈、每圈 ${pointsPerCycle(info.shape)} 点，请核对数据工厂参数。`
  if (!info.targets.includes(config.device === "cpu" ? "cpu" : "cuda"))
    return `${info.precision?.toUpperCase() ?? "ONNX"} 模型不支持所选设备，可用设备为 ${info.targets.join("、")}。`
}

export function evaluableAsset(asset: ModelAsset): asset is EvaluationAsset {
  return !onnxIssue(asset)
}

/** The UI and submission server use the same sample shape and window requirements. */
export function onnxInput(info: ModelManifest) {
  const factory = definitions("datafactory").find(onnxOnly)
  if (!factory) throw new Error("DeepPlatform 未提供 ONNX 评估数据工厂。")
  return {
    early_cycles: info.shape[1],
    points_per_cycle: pointsPerCycle(info.shape),
    platform: {
      factory: {
        type: factory.type,
        capabilities: factory.capabilities,
        channels: info.channels,
        preprocessing: info.preprocessing,
        params: {},
      },
      modelParams: {},
    },
  }
}
