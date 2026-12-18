import { Segmented } from "antd"
import { useState } from "react"
import { evaluationLabel, isEvaluation } from "../../../contracts/http/experiments"
import { count, decimal, signed } from "../../ui/format"
import { relativeError } from "./comparison"
import type { ModelSeries } from "./predictionPlots"

const keys = { MAE: "mae", RMSE: "rmse", MAPE: "mape" } as const

export function ComparisonScores({ models }: { models: ModelSeries[] }) {
  const [metric, setMetric] = useState<keyof typeof keys>("MAE")
  const scores = models.flatMap((m) => {
    const { metrics, estimates } = m.run
    if (!metrics) return []
    const good = estimates.filter((row) => (relativeError(row) ?? Infinity) <= 15).length
    const total = metrics.evaluated ?? estimates.filter((row) => row.actual != null).length
    return [{ ...m, score: metrics[keys[metric]], good, total }]
  })
  const max = Math.max(0, ...scores.map((s) => s.score))
  const min = Math.min(...scores.map((s) => s.score))
  const base = scores[0]
  const best = scores
    .filter((s) => s.score === min)
    .map((s) => `R${s.run.number}`)
    .join("、")
  return (
    <>
      <div className="run-row plot-description">
        <Segmented<keyof typeof keys>
          options={Object.keys(keys) as (keyof typeof keys)[]}
          value={metric}
          onChange={setMetric}
          aria-label="对比指标"
          size="small"
        />
        {base && (
          <span>
            {best} 的 {metric} 最低，{decimal(min)}
            {metric === "MAPE" ? "%" : " 圈"}。
            {base.score > min &&
              `较 R${base.run.number} 低 ${decimal(base.score - min)}${metric === "MAPE" ? " 个百分点" : " 圈"}。`}
            {scores.length > 1 && "仅比较本次对齐的样本。"}
          </span>
        )}
      </div>
      {scores.map(({ run: r, score, good, total, color }) => (
        <div className="compare-score" key={r.id}>
          <div className="run-row">
            <strong>
              R{r.number} · {r.config.model}
            </strong>
            <span>
              {r.name} · 修订 {r.revision}
            </span>
            <span className="context">
              {r.dataset} D{r.version}/S{r.split} · {evaluationLabel(r.config)} {count(total)} 块
              {!isEvaluation(r.config) &&
                ` · 训练 ${count(r.counts.train)} 块 · ${r.bestEpoch ? `最佳轮次 ${r.bestEpoch}` : `最终轮次 ${r.epoch}`}`}
            </span>
          </div>
          <div className="score-row">
            <div className="score-track">
              <div style={{ backgroundColor: color, width: `${max ? (score * 100) / max : 0}%` }} />
            </div>
            <strong className={score === min ? "positive" : ""}>
              {decimal(score)}
              {metric === "MAPE" ? "%" : " 圈"}
            </strong>
            {base && scores.length > 1 && (
              <span>
                {base.run.id === r.id
                  ? "基准"
                  : `降低 ${signed(base.score - score)}${metric === "MAPE" ? " 个百分点" : " 圈"}`}
              </span>
            )}
            <span>
              ±15% 内 {count(good)}/{count(total)} · {decimal((100 * good) / total)}%
            </span>
          </div>
        </div>
      ))}
    </>
  )
}
