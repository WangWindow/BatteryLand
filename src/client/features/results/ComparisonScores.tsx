import { Empty, Segmented } from "antd"
import { useState } from "react"
import { aggregation } from "../../../contracts/compute/federation"
import { higherIsBetter, metricKey, metricUnit, primaryMetric } from "../../../contracts/compute/metrics"
import { partitionLabel } from "../../../contracts/http/datasets"
import { evaluationLabel, isEvaluation, modelLabel } from "../../../contracts/http/experiments"
import { count, signed } from "../../ui/format"
import { comparisonMetric, scoreText } from "../../ui/metrics"
import { timing } from "./Measures"
import type { ModelSeries } from "./predictionPlots"

export function ComparisonScores({ models }: { models: ModelSeries[] }) {
  const [picked, setPicked] = useState<string>()
  const first = models[0]?.run
  const common = new Map(first?.metrics?.requested.map((m) => [metricKey(m), m]))
  for (const key of common.keys())
    if (!models.every(({ run }) => run.metrics?.requested.some((m) => metricKey(m) === key))) common.delete(key)
  const primary = first && primaryMetric(first.config)
  const metric =
    (picked && common.get(picked)) || (primary && common.get(metricKey(primary))) || common.values().next().value
  if (!first || !metric) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选实验没有共同的评估指标" />
  const higher = higherIsBetter(first.config, metric)
  const unit = metricUnit(metric)
  const scores = models.flatMap((m) => {
    const metrics = m.run.metrics
    const score = metrics?.requested.find((item) => metricKey(item) === metricKey(metric))
    return metrics && score ? [{ ...m, score: score.value, total: metrics.evaluated }] : []
  })
  const values = scores.map((s) => s.score)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const best = higher ? max : min
  const low = Math.min(0, min)
  const span = Math.max(0, max) - low || 1
  const offset = (value: number) => `${((value - low) / span) * 100}%`
  const base = scores[0]
  return (
    <>
      <div className="run-row plot-description">
        <Segmented<string>
          className="metric-options"
          options={Array.from(common, ([value, spec]) => ({ value, label: comparisonMetric(spec) }))}
          value={metricKey(metric)}
          onChange={setPicked}
          aria-label="对比指标"
          size="small"
        />
        <span className="context">{higher ? "越高越好" : "越低越好"}</span>
      </div>
      {scores.map(({ run: r, score, total, color, label }) => (
        <div className="compare-score" key={r.id}>
          <div className="run-row">
            <strong>{label}</strong>
            <span>{modelLabel(r.config)}</span>
            <span className="context">
              {r.clients.length ? `${aggregation(r.config)} · ${r.clients.length} 个客户端` : partitionLabel(r)} ·{" "}
              {evaluationLabel(r.config)} {count(total)} 块
              {!isEvaluation(r.config) &&
                ` · 训练 ${count(r.counts.train)} 块 · Checkpoint ${r.clients.length ? "Round" : "Epoch"} ${r.bestEpoch ?? r.epoch}`}
            </span>
            {r.inference && <span className="context">推理中位数 / P95 · {timing(r)}</span>}
          </div>
          <div className="score-row">
            <div className="score-track">
              <div
                style={{
                  backgroundColor: color,
                  marginLeft: offset(Math.min(0, score)),
                  width: `${(Math.abs(score) / span) * 100}%`,
                }}
              />
              {min < 0 && max > 0 && <span style={{ left: offset(0) }} />}
            </div>
            <strong className={score === best ? "positive" : ""}>{scoreText(score, unit)}</strong>
            {base && scores.length > 1 && (
              <span>
                {base.run.id === r.id ? "基准" : `较基准 ${signed(score - base.score)} ${metricUnit(metric, true)}`}
              </span>
            )}
          </div>
        </div>
      ))}
    </>
  )
}
