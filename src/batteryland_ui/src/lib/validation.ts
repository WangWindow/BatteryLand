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
  federated_settings_missing: "联邦任务需要在 batteryland.federated 里写服务端房间设置。",
  federated_settings_unexpected: "batteryland.federated 只能用于联邦训练任务。",
  federated_parameters_invalid: "服务端房间设置不完整或有未知字段；联邦任务的 task 不需要参数。",
  federated_strategy_unknown: "所选聚合策略不可用。",
  federated_strategy_parameters_invalid: "聚合策略的参数不正确。",
  federated_rounds_invalid: "联邦轮数必须是正整数。",
  federated_local_epochs_invalid: "每轮本地训练轮数必须是正整数。",
  federated_expected_clients_invalid: "需要加入的客户端数量必须是大于 1 的整数。",
  federated_split_not_allowed: "联邦实验不选择数据集；每个客户端加入时自己选择数据集。",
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

/**
 * Editor surface a limitation concerns: a bound field at the top, a config
 * scope, or nothing when the fix lives outside the page. The editor marks the
 * matching control and lets a limitation line jump to it.
 */
export type ValidationTarget =
  | "split"
  | "federated"
  | "checkpoint"
  | "strategy"
  | "strategyParams"
  | "rounds"
  | "localEpochs"
  | "expectedClients"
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
  federated_settings_missing: "federated",
  federated_settings_unexpected: "federated",
  federated_parameters_invalid: "federated",
  federated_strategy_unknown: "strategy",
  federated_strategy_parameters_invalid: "strategyParams",
  federated_rounds_invalid: "rounds",
  federated_local_epochs_invalid: "localEpochs",
  federated_expected_clients_invalid: "expectedClients",
  federated_split_not_allowed: "split",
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
