import { evaluateEstimates } from "../../../contracts/compute/metrics"
import { evaluationRole, isEvaluation, samePredictionRange } from "../../../contracts/http/experiments"
import type { Estimate, RunReport } from "../../../contracts/http/runs"

export interface Alignment {
  report: RunReport
  common: number
  excluded: string[]
  compatible: boolean
  differences: string[]
}

/** Explain the immutable evaluation key. Missing labels match only other missing labels. */
export function align(run: RunReport, peers: RunReport[]): Alignment[] {
  const actual = new Map(run.estimates.map((p) => [p.digest, p.actual]))
  return peers.map((report) => {
    const excluded: string[] = []
    let common = 0,
      conflicts = 0
    for (const estimate of report.estimates) {
      const expected = actual.get(estimate.digest)
      if (expected === undefined) continue
      if (expected === estimate.actual) common++
      else conflicts++
    }
    const here = run.estimates.length - common - conflicts
    const there = report.estimates.length - common - conflicts
    if (here) excluded.push(`仅当前运行有 ${here} 块`)
    if (there) excluded.push(`仅对照运行有 ${there} 块`)
    if (conflicts) excluded.push(`${conflicts} 块的 EOL 标签或缺失状态不同`)
    if (run.metrics && report.metrics && run.metrics.aggregation !== report.metrics.aggregation)
      excluded.push("原指标分别按观测次数和电芯计算")
    const sampleIssues = excluded.length
    const current = run.config
    const other = report.config
    if (current.early_cycles !== other.early_cycles)
      excluded.push(`观察窗口 ${current.early_cycles} 与 ${other.early_cycles} 圈`)
    else if (!samePredictionRange(current, other)) excluded.push("参与预测的循环范围不同")
    if (evaluationRole(current) !== evaluationRole(other)) excluded.push("评估组用途不同")
    if (current.target_task_type !== other.target_task_type) excluded.push("预测目标不同")
    if (run.environment.features !== report.environment.features) excluded.push("输入处理版本不同")
    if (!excluded.length && report.testKey !== run.testKey) excluded.push("评估签名不同")
    const differences: string[] = []
    if (
      current.split_id !== other.split_id ||
      run.clients.map((c) => c.splitId).join() !== report.clients.map((c) => c.splitId).join()
    )
      differences.push("数据划分")
    if (current.points_per_cycle !== other.points_per_cycle) differences.push("采样点数")
    if (run.environment.gpu?.name !== report.environment.gpu?.name) differences.push("计算设备")
    if (!isEvaluation(current) && !isEvaluation(other)) {
      if ((run.trial?.seed ?? current.seed) !== (report.trial?.seed ?? other.seed)) differences.push("种子")
      if (current.epochs !== other.epochs) differences.push("Epochs")
      if (run.counts.train !== report.counts.train) differences.push("训练样本量")
    }
    return { report, common, excluded, differences, compatible: common > 0 && sampleIssues === excluded.length }
  })
}

/** Keep retained samples in the reference order, even if peers were batched differently. */
export function intersectReports(base: RunReport, partners: Alignment[]) {
  const participants = [base, ...partners.filter((item) => item.compatible).map((item) => item.report)]
  if (participants.length < 2) return []
  const entries = participants.map((report) => ({ report, rows: new Map(report.estimates.map((e) => [e.digest, e])) }))
  const shared = base.estimates.filter(
    (e) => e.actual != null && entries.every(({ rows }) => rows.get(e.digest)?.actual === e.actual),
  )
  if (!shared.length) return []
  return entries.map(({ rows, report: r }): RunReport => {
    const estimates = shared.map((e) => rows.get(e.digest)).filter((row) => row !== undefined)
    // If no labelled cell was excluded the provider's score is still exact,
    // including metrics for which the workbench has no subset calculation.
    const complete = r.metrics?.aggregation === "mean_by_battery" && r.metrics.evaluated === estimates.length
    const metrics = complete ? r.metrics : evaluateEstimates(estimates, r.config.metrics ?? r.metrics?.requested)
    // Timings are aggregate measurements of the complete run, not a subset of rows.
    return { ...r, estimates, metrics, inference: estimates.length === r.estimates.length ? r.inference : undefined }
  })
}

export function relativeError(row: Estimate | undefined) {
  if (!row?.actual) return null
  return (Math.abs(row.estimate - row.actual) * 100) / row.actual
}

export function absoluteError(row?: Estimate) {
  return row?.actual == null ? null : Math.abs(row.estimate - row.actual)
}

/** Only score a pair with matching cell content and the same known label. Positive means lower error. */
export function errorReduction(base: Estimate, other?: Estimate) {
  if (base.digest !== other?.digest || base.actual === null || base.actual !== other.actual) return null
  return Math.abs(base.estimate - base.actual) - Math.abs(other.estimate - other.actual)
}

export function pairPredictions(base: RunReport, estimates: Map<string, Estimate>) {
  let better = 0,
    worse = 0,
    tied = 0
  let pairs = 0
  let totalDifference = 0
  let largestDifference = 0
  for (const row of base.estimates) {
    const other = estimates.get(row.digest)
    if (!other) continue
    const difference = Math.abs(row.estimate - other.estimate)
    pairs++
    totalDifference += difference
    largestDifference = Math.max(largestDifference, difference)
    const delta = errorReduction(row, other)
    if (delta === null) continue
    if (delta > 0) better++
    else if (delta < 0) worse++
    else tied++
  }
  return {
    better,
    worse,
    tied,
    meanDifference: pairs ? totalDifference / pairs : null,
    largestDifference,
  }
}
