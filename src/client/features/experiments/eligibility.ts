import { definition, needsFullWindow, transferSupport } from "../../../contracts/compute/components/catalog"
import { isFederated } from "../../../contracts/compute/federation"
import { lastCycleBeforeEol, observationLimit } from "../../../contracts/compute/training"
import { isTransfer, sampleSizeMessage } from "../../../contracts/compute/transfer"
import type { Registry } from "../../../contracts/http/components"
import { includedRoles, missingGroups } from "../../../contracts/http/datasets"
import {
  type EvaluationRole,
  type ExperimentConfig,
  evaluationRole,
  isEvaluation,
  type ModelInput,
  numberFields,
  type Partition,
  type ValidationSummary,
} from "../../../contracts/http/experiments"
import { count } from "../../ui/format"
import { roleLabels } from "../datasets/labels"

type Purpose = "training" | "transfer" | "federation" | "inference"

export function participantCounts({ counts }: ValidationSummary) {
  return includedRoles
    .filter((role) => counts[role] > 0)
    .map((role) => `${roleLabels[role]} ${count(counts[role])}`)
    .join(" · ")
}

export function windowLimit(part: Partition) {
  return Math.min(observationLimit(part.minRecords, part.minEol, part.rawLimit), numberFields.early_cycles.max)
}

/** EOL 给出的硬上限：平台跳过 EOL 不超过观察窗口的电芯。 */
function eolLimit(part: Partition) {
  return part.minEol == null ? undefined : lastCycleBeforeEol(part.minEol)
}

/** Show what the selected partition contains. Validation explains the effect of a longer window. */
export function windowHint(part: Partition) {
  const summary = []
  if (part.minEol != null) summary.push(`最早 EOL ${part.minEol} 圈`)
  if (part.minRecords != null) summary.push(`最短记录 ${part.minRecords} 条`)
  if (part.rawLimit != null && part.rawLimit === windowLimit(part)) summary.push(`EOL 前最少 ${part.rawLimit} 条`)
  return summary.join(" · ") || "无窗口统计"
}

export function skippedHint(part: Partition, cutoff: number, role?: EvaluationRole) {
  const groups = includedRoles
    .filter((group) => (!role || group === role) && part.skipped[group])
    .map((group) => `${roleLabels[group]} ${count(part.skipped[group])} 块`)
  return groups.length ? `EOL ≤ ${cutoff} 圈，跳过${groups.join("、")}` : undefined
}

/** Each partition query reports only the participants relevant to its purpose. */
function membershipIssue(part: Partition, purpose: Purpose, role: EvaluationRole = "test") {
  if (part.overlap) {
    const n = count(part.overlap)
    if (purpose === "federation") return `与其他客户端重叠 ${n} 块电芯`
    if (purpose === "transfer") return `与源域重叠 ${n} 块电芯`
    return `${n} 块评估电芯曾参与该模型的训练或验证`
  }
  const required = purpose === "inference" ? [role] : purpose === "transfer" ? includedRoles : ["train" as const]
  const empty = required.find((group) => !part.counts[group] && part.skipped[group])
  if (empty) return `${roleLabels[empty]}组全部电芯的 EOL 都不超过观察窗口`
  if (purpose === "inference") {
    if (!part.counts[role]) return `没有${roleLabels[role]}电芯`
  } else {
    if (!part.counts.train) return "没有训练电芯"
    const missing = missingGroups(part.counts)
    if (purpose === "transfer" && missing.length) return `缺少${missing.map((role) => roleLabels[role]).join("、")}电芯`
  }
}

/** Target inputs can be narrowed after selecting a partition. Independence always applies to the full split. */
export function transferOptionIssue(part: Partition) {
  return membershipIssue(part, "transfer")
}

export function partitionIssue(part: Partition, purpose: Purpose = "training", role: EvaluationRole = "test") {
  const issue = membershipIssue(part, purpose, role)
  if (issue) return issue
  if (part.invalid) return `${count(part.invalid)} 块电芯缺少有效额定容量或与当前索引不一致`
}

export function inferenceIssue(part: Partition, config: ModelInput, role: EvaluationRole = "test"): Issue | undefined {
  const problem = partitionIssue(part, "inference", role)
  if (problem && !part.overlap && !part.counts[role] && part.skipped[role])
    return { message: `${problem}。${fixedWindowHint}` }
  return problem ? { message: problem } : windowIssue(config, part, "inference")
}

export const fixedWindowHint = "模型的观察窗口固定。要评估被跳过的电芯，请选择观察窗口更短的模型。"

export interface Issue {
  message: string
  useAll?: number
  disableEarlyStop?: boolean
  trainingWindow?: number
  /** false 表示只提示，不挡住运行：平台能处理，但结果值得留意。 */
  blocking?: boolean
}

function windowIssue(config: ModelInput, part: Partition, purpose: Purpose, prefix = ""): Issue | undefined {
  const window = config.early_cycles
  if (needsFullWindow(config) && part.minRecords != null && part.minRecords < window)
    return {
      message: `${prefix}最短记录只有 ${part.minRecords} 条，${config.platform?.factory.type} 需要完整的 ${window} 条。`,
    }
  const limit = windowLimit(part)
  if (window <= limit) return
  const eol = eolLimit(part)
  if (purpose === "inference" && eol !== undefined && window > eol)
    return { blocking: false, message: `EOL ≤ ${window} 圈的电芯将跳过。${fixedWindowHint}` }
  const reason =
    eol !== undefined && window > eol
      ? `EOL ≤ ${window} 圈的电芯将跳过${eol > 0 ? `。窗口缩至 ${eol} 条以内可保留全部电芯` : ""}`
      : part.rawLimit === limit
        ? `按记录顺序取样时，部分电芯的第 ${limit + 1} 条已达到 EOL`
        : `少于 ${window} 条的记录将补零后参与计算`
  return { blocking: false, message: `${prefix}${reason}。` }
}

export function configurationIssue(
  config: ExperimentConfig,
  parts: (Partition | undefined)[],
  registry?: Registry,
): Issue | undefined {
  const federation = isFederated(config)
  const transfer = isTransfer(config)
  const purpose = federation ? "federation" : transfer ? "transfer" : "training"
  const participants: Partition[] = []
  for (const [i, part] of parts.entries()) {
    const prefix = federation ? `客户端 ${i + 1} · ` : ""
    if (!part) return { message: `${prefix}找不到配置中的数据版本或划分，请重新选择。` }
    if (isEvaluation(config)) return inferenceIssue(part, config, evaluationRole(config))
    const problem = partitionIssue(part, purpose)
    if (problem && !part.overlap && part.skippedTrainingWindow !== undefined) {
      const reason = `${prefix}${problem}（${config.early_cycles} 条）。`
      if (transfer && !transferSupport(config, registry).shortWindow) return { message: reason + fixedWindowHint }
      const limit = part.skippedTrainingWindow
      if (limit < numberFields.early_cycles.min) return { message: `${reason}请核对训练电芯的 EOL 和循环记录。` }
      const factory = definition("datafactory", config.platform?.factory.type, registry)
      const model = transfer ? undefined : definition("model", config.model, registry)
      for (const component of [factory, model]) {
        const rule = component?.parameters.find((p) => p.name === "early_cycle_threshold")?.constraint
        if (component && rule?.minimum !== undefined && limit < rule.minimum)
          return { message: `${reason}${component.type} 最少需要 ${rule.minimum} 条记录，请核对训练电芯或更换组件。` }
      }
      return {
        message: `${reason}按训练组记录，可将观察窗口缩短至 ${limit} 条。`,
        trainingWindow: limit,
      }
    }
    if (problem) return { message: `${prefix}${problem}，请核对成员或更换划分。` }
    if (!federation && !transfer && !part.counts.validation && config.components?.earlyStop?.enabled)
      return { message: "当前划分没有可用的验证电芯，无法提前停止。", disableEarlyStop: true }
    if (transfer && config.target_train_sizes) {
      const requested = Math.max(...config.target_train_sizes)
      if (requested > part.counts.train)
        return {
          message: sampleSizeMessage(requested, part.counts.train),
          useAll: config.target_train_sizes.length === 1 ? part.counts.train : undefined,
        }
    }
    participants.push(part)
  }
  // All clients run the same input shape. Report the tightest bound, even when the first client also exceeds it.
  const limit = Math.min(...participants.map(windowLimit))
  if (config.early_cycles <= limit) return
  const index = participants.findIndex((p) => windowLimit(p) === limit)
  const limiting = participants[index]
  if (!limiting) return
  const prefix = federation ? `客户端 ${index + 1} 的限制最严。` : ""
  return windowIssue(config, limiting, purpose, prefix)
}
