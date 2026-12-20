import { isFederated } from "../../../contracts/compute/federation"
import { observationLimit } from "../../../contracts/compute/training"
import { isTransfer, sampleSizeMessage } from "../../../contracts/compute/transfer"
import { includedRoles, missingGroups } from "../../../contracts/http/datasets"
import {
  type EvaluationRole,
  type ExperimentConfig,
  evaluationRole,
  isEvaluation,
  numberFields,
  type Partition,
} from "../../../contracts/http/experiments"
import { count } from "../../ui/format"
import { roleLabels } from "../datasets/labels"

type Purpose = "training" | "transfer" | "federation" | "inference"

export function windowLimit(part: Partition) {
  return Math.min(observationLimit(part.minRecords, part.minEol, part.rawLimit), numberFields.early_cycles.max)
}

/** EOL 给出的硬上限：平台跳过 EOL 不超过观察窗口的电芯。 */
function eolLimit(part: Partition) {
  return part.minEol == null ? undefined : Math.max(0, Math.ceil(part.minEol) - 1)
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

export function inferenceIssue(part: Partition, required: number, role: EvaluationRole = "test"): Issue | undefined {
  const problem = partitionIssue(part, "inference", role)
  return problem ? { message: problem } : windowIssue(required, part, "inference")
}

export const fixedWindowHint = "模型的观察窗口固定。要评估被跳过的电芯，请选择观察窗口更短的模型。"

export interface Issue {
  message: string
  useAll?: number
  example?: number
  /** false 表示只提示，不挡住运行：平台能处理，但结果值得留意。 */
  blocking?: boolean
}

/**
 * 窗口长于划分里最短的电芯时有两种情况，平台都能处理，因此都只是提示。
 * EOL 不超过窗口的电芯无法提供完整的观察窗口，平台不会使用它们，本次实验不包含它们；
 * 记录少于窗口、但 EOL 足够长的电芯由平台补零。实验里实际参与了哪些电芯由服务端校验给出。
 */
function windowIssue(window: number, part: Partition, purpose: Purpose, prefix = ""): Issue | undefined {
  const limit = windowLimit(part)
  if (window <= limit) return
  // A fixed tutorial example, never a hyperparameter derived from the test labels.
  const example = limit >= 10 ? 10 : undefined
  const eol = eolLimit(part)
  if (purpose === "inference" && eol !== undefined && window > eol)
    return { blocking: false, message: `EOL ≤ ${window} 圈的电芯将跳过。${fixedWindowHint}` }
  const reason =
    eol !== undefined && window > eol
      ? `EOL ≤ ${window} 圈的电芯将跳过${eol > 0 ? `。窗口缩至 ${eol} 条以内可保留全部电芯` : ""}`
      : part.rawLimit === limit
        ? `按记录顺序取样时，部分电芯的第 ${limit + 1} 条已达到 EOL`
        : `少于 ${window} 条的记录将补零后参与计算`
  return { blocking: false, example, message: `${prefix}${reason}。` }
}

export function configurationIssue(config: ExperimentConfig, parts: (Partition | undefined)[]): Issue | undefined {
  const federation = isFederated(config)
  const transfer = isTransfer(config)
  const purpose = federation ? "federation" : transfer ? "transfer" : "training"
  const participants: Partition[] = []
  for (const [i, part] of parts.entries()) {
    const prefix = federation ? `客户端 ${i + 1} · ` : ""
    if (!part) return { message: `${prefix}找不到配置中的数据版本或划分，请重新选择。` }
    if (isEvaluation(config)) return inferenceIssue(part, config.early_cycles, evaluationRole(config))
    const problem = partitionIssue(part, purpose)
    if (problem) return { message: `${prefix}${problem}，请核对成员或更换划分。` }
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
  return windowIssue(config.early_cycles, limiting, purpose, prefix)
}
