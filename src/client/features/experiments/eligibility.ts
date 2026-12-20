import { isFederated } from "../../../contracts/compute/federation"
import { observationLimit } from "../../../contracts/compute/training"
import { isTransfer } from "../../../contracts/compute/transfer"
import { missingGroups } from "../../../contracts/http/datasets"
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

/** 划分对观察窗口的说明：EOL 限制时是上限，否则是让每块电芯都有完整记录的建议。 */
export function windowHint(part: Partition) {
  const eol = eolLimit(part)
  const limit = windowLimit(part)
  return eol !== undefined && eol <= limit
    ? `窗口上限 ${eol} 条（最早 EOL ${part.minEol} 圈）`
    : `窗口建议不超过 ${limit} 条（最短记录 ${part.minRecords ?? "未知"} 条）`
}

/** Each partition query reports only the participants relevant to its purpose. */
function membershipIssue(part: Partition, purpose: Purpose, role: EvaluationRole = "test") {
  if (part.overlap) {
    const n = count(part.overlap)
    if (purpose === "federation") return `与其他客户端重叠 ${n} 块电芯`
    if (purpose === "transfer") return `与源域重叠 ${n} 块电芯`
    return `${n} 块评估电芯曾参与该模型的训练或验证`
  }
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
  if (!windowLimit(part)) return "没有满足记录数和 EOL 的可用观察窗口"
}

export function inferenceIssue(part: Partition, required: number, role: EvaluationRole = "test"): Issue | undefined {
  const problem = partitionIssue(part, "inference", role)
  return problem ? { message: problem } : windowIssue(required, part)
}

export interface Issue {
  message: string
  example?: number
  /** false 表示只提示，不挡住运行：平台能处理，但结果值得留意。 */
  blocking?: boolean
}

/**
 * 窗口超过划分的上限时有两种情况。EOL 不超过窗口的电芯会被平台跳过，必须拦下；
 * 记录少于窗口、但 EOL 足够长的电芯由平台补零，只提示。
 */
function windowIssue(window: number, part: Partition, prefix = ""): Issue | undefined {
  const limit = windowLimit(part)
  if (window <= limit) return
  // A fixed tutorial example, never a hyperparameter derived from the test labels.
  const example = limit >= 10 ? 10 : undefined
  const eol = eolLimit(part)
  if (eol !== undefined && window > eol)
    return {
      example,
      message: `${prefix}最早 EOL 为 ${part.minEol} 圈，不超过观察窗口 ${window} 条，平台会跳过这块电芯。请缩短至 1–${eol} 条，或把它移出划分。`,
    }
  const reason =
    part.rawLimit === limit
      ? `有电芯在第 ${limit + 1} 条记录的原始循环号已达到 EOL，而平台按记录条数读取，不按原始循环号`
      : `有电芯的记录少于观察窗口（最短 ${part.minRecords} 条），平台会为缺失的循环补零并当作真实数据`
  return { blocking: false, example, message: `${prefix}${reason}。建议缩短至 1–${limit} 条。` }
}

export function configurationIssue(config: ExperimentConfig, parts: (Partition | undefined)[]): Issue | undefined {
  const federation = isFederated(config)
  const transfer = isTransfer(config)
  const purpose = federation ? "federation" : transfer ? "transfer" : "training"
  const participants: Partition[] = []
  for (const [i, part] of parts.entries()) {
    const prefix = federation ? `客户端 C${i + 1} · ` : ""
    if (!part) return { message: `${prefix}找不到配置中的数据版本或划分，请重新选择。` }
    const problem = isEvaluation(config)
      ? inferenceIssue(part, config.early_cycles, evaluationRole(config))
      : partitionIssue(part, purpose)
    if (problem) return { message: `${prefix}${problem}，请核对成员或更换划分。` }
    if (transfer && Math.max(...config.target_train_sizes) > part.counts.train)
      return { message: `此划分最多有 ${part.counts.train} 块训练电芯，请调整目标域样本数。` }
    participants.push(part)
  }
  // All clients run the same input shape. Report the tightest bound, even when the first client also exceeds it.
  const limit = Math.min(...participants.map(windowLimit))
  if (config.early_cycles <= limit) return
  const index = participants.findIndex((p) => windowLimit(p) === limit)
  const limiting = participants[index]
  if (!limiting) return
  const prefix = federation ? `客户端 C${index + 1} 的限制最严。` : ""
  return windowIssue(config.early_cycles, limiting, prefix)
}
