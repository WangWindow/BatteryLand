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
}

const limitationLabels: Record<string, string> = {
  checkpoint_required: "请选择源模型（权重）。",
  checkpoint_missing: "所选权重已不存在，请重新选择。",
  checkpoint_missing_scalers: "评估需要 label_scaler 和 life_class_scaler；该权重缺少这些文件。",
  checkpoint_model_mismatch: "权重与配置中的模型不匹配。",
  custom_split_requires_batterylife_adapter: "当前数据集需要 BatteryLife 自定义数据工厂。",
  empty_training_partition: "训练、验证或测试分组不能为空。",
  source_files_missing_or_unreadable: "数据集中的电池文件缺失或不可读。",
  ambiguous_member_file_names: "数据集存在同名文件，无法确定唯一来源。",
}

export function validationFingerprint(
  configText: string,
  splitId: string,
  splitVersion: number,
  checkpointId = "",
): string {
  return `${splitId}\u0000${splitVersion}\u0000${checkpointId}\u0000${configText}`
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
      })
    } else {
      lines.push({
        code: detail.code,
        text: `组件 ${name} 已删除。`,
        componentAction: "恢复",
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
