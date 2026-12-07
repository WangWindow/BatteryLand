import type { Validation } from "../api/types"
import { checkpointValidation, differenceSummary } from "./checkpoints"
import { categories } from "./format"

export type ValidationState = {
  validation: Validation
  fingerprint: string
}

export type ValidationLimitationLine = {
  code: string
  text: string
  /** Component limitations link to 组件库 with the matching lifecycle action. */
  componentAction?: "启用" | "恢复"
  /** Config scope of a component limitation, so the editor can jump there. */
  scope?: string
}

const limitationLabels: Record<string, string> = {
  checkpoint_required: "请选择源模型（权重）。",
  checkpoint_missing: "所选权重已不存在，请重新选择。",
  checkpoint_missing_scalers: "评估需要 label_scaler 和 life_class_scaler；该权重缺少这些文件。",
  checkpoint_model_mismatch: "权重与配置中的模型不匹配。",
  empty_training_partition: "训练、验证或测试分组不能为空。",
  source_files_missing_or_unreadable: "数据集中的电池文件缺失或不可读。",
  ambiguous_member_file_names: "数据集存在同名文件，无法确定唯一来源。",
  federated_unsupported: "当前训练插件不支持联邦训练。",
  federated_parameters_invalid: "联邦任务参数不完整：需要算法、轮数和本地轮数。",
  federated_strategy_unknown: "所选联邦算法不可用。",
  federated_strategy_parameters_invalid: "联邦算法的参数不正确。",
  federated_rounds_invalid: "轮数必须是正整数。",
  federated_local_epochs_invalid: "本地轮数必须是正整数。",
  federated_split_missing: "所选联邦划分已不存在，请重新选择。",
  federated_split_unusable: "所选联邦划分不能用于训练：成员文件缺失或不可读。",
  federated_split_requires_federated_task: "联邦划分只能用于联邦训练任务。",
  federated_task_requires_federated_split: "联邦训练需要选择一个联邦划分。",
}

export function validationFingerprint(configText: string, splitReference: string, checkpointId = ""): string {
  return `${splitReference}\u0000${checkpointId}\u0000${configText}`
}

export function currentValidation(state: ValidationState | null, fingerprint: string): Validation | null {
  return state?.fingerprint === fingerprint ? state.validation : null
}

/**
 * One line per server limitation. Component lifecycle limitations name the
 * affected component and point at 组件库; the caller renders the link.
 */
export function limitationLines(validation: Validation): ValidationLimitationLine[] {
  const lines: ValidationLimitationLine[] = []
  const details = validation.limitation_details ?? []
  const componentDetails = details.filter(
    (detail) => detail.code === "component_disabled" || detail.code === "component_deleted",
  )
  for (const detail of componentDetails) {
    const title = detail.scope ? (categories[detail.scope] ?? detail.scope) : ""
    const name = [title, detail.type].filter(Boolean).join(" ")
    if (detail.code === "component_disabled") {
      lines.push({
        code: detail.code,
        text: `组件 ${name} 已禁用。`,
        componentAction: "启用",
        scope: detail.scope ?? undefined,
      })
    } else {
      lines.push({
        code: detail.code,
        text: `组件 ${name} 已删除。`,
        componentAction: "恢复",
        scope: detail.scope ?? undefined,
      })
    }
  }
  const hasDisabledDetail = componentDetails.some((detail) => detail.code === "component_disabled")
  const hasDeletedDetail = componentDetails.some((detail) => detail.code === "component_deleted")

  const seen = new Set<string>()
  for (const code of validation.limitations) {
    if (seen.has(code)) continue
    seen.add(code)
    if (code === "component_disabled") {
      if (!hasDisabledDetail) {
        lines.push({
          code,
          text: "配置引用的组件已禁用。",
          componentAction: "启用",
        })
      }
      continue
    }
    if (code === "component_deleted") {
      if (!hasDeletedDetail) {
        lines.push({
          code,
          text: "配置引用的组件已删除。",
          componentAction: "恢复",
        })
      }
      continue
    }
    const label = limitationLabels[code] ?? code.replaceAll("_", " ")
    if (code === "checkpoint_model_mismatch") {
      const checkpoint = checkpointValidation(validation)
      const summary = checkpoint ? differenceSummary(checkpoint.differences) : ""
      lines.push({ code, text: summary ? `${label} ${summary}` : label })
      continue
    }
    if (code === "checkpoint_missing_scalers") {
      const missing = checkpointValidation(validation)?.missing_scalers ?? []
      lines.push({
        code,
        text: missing.length
          ? `评估需要 label_scaler 和 life_class_scaler；缺少：${missing.join("、")}。`
          : label,
      })
      continue
    }
    lines.push({ code, text: label })
  }
  return lines
}

/** Semicolon-joined limitation text for compact surfaces. */
export function limitationText(validation: Validation): string {
  return limitationLines(validation)
    .map((line) => line.text)
    .join("；")
}

/**
 * Editor surface a limitation concerns: a bound field at the top, a config
 * scope, or nothing when the fix lives outside the page. The editor marks the
 * matching control and lets a limitation line jump to it.
 */
export type ValidationTarget =
  | "split"
  | "federatedSplit"
  | "checkpoint"
  | "strategy"
  | "strategyParams"
  | "rounds"
  | "localEpochs"
  | "dataset"

const targetByCode: Record<string, ValidationTarget> = {
  checkpoint_required: "checkpoint",
  checkpoint_missing: "checkpoint",
  checkpoint_missing_scalers: "checkpoint",
  checkpoint_model_mismatch: "checkpoint",
  empty_training_partition: "dataset",
  source_files_missing_or_unreadable: "dataset",
  ambiguous_member_file_names: "dataset",
  federated_unsupported: "strategy",
  federated_parameters_invalid: "rounds",
  federated_strategy_unknown: "strategy",
  federated_strategy_parameters_invalid: "strategyParams",
  federated_rounds_invalid: "rounds",
  federated_local_epochs_invalid: "localEpochs",
  federated_split_missing: "federatedSplit",
  federated_split_unusable: "federatedSplit",
  federated_split_requires_federated_task: "federatedSplit",
  federated_task_requires_federated_split: "federatedSplit",
}

/** Targets named by a validation result, first mentioned first, deduplicated. */
export function limitationTargets(limitations: string[]): ValidationTarget[] {
  const targets: ValidationTarget[] = []
  for (const code of limitations) {
    const target = targetByCode[code]
    if (target && !targets.includes(target)) targets.push(target)
  }
  return targets
}
