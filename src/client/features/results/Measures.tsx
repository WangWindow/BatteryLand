import { Table } from "antd"
import { aggregation } from "../../../contracts/compute/federation"
import { metricKey } from "../../../contracts/compute/metrics"
import { methodName } from "../../../contracts/compute/transfer"
import { isEvaluation } from "../../../contracts/http/experiments"
import type { RunReport } from "../../../contracts/http/runs"
import { count, decimal } from "../../ui/format"
import { metricTitle, scoreText } from "../../ui/metrics"

export function Measures({ runs }: { runs: RunReport[] }) {
  if (runs.length > 2) {
    const metrics = new Map(runs.flatMap((run) => run.metrics?.requested.map((m) => [metricKey(m), m] as const) ?? []))
    const intervals = runs.some((r) => r.metrics?.coverage != null)
    return (
      <Table<RunReport>
        size="small"
        rowKey="id"
        dataSource={runs}
        pagination={false}
        scroll={{ x: "max-content" }}
        columns={[
          { title: "运行", width: 70, fixed: "start", render: (_, r) => `R${r.number}` },
          {
            title: "模型或策略",
            width: 195,
            ellipsis: true,
            render: (_, r) =>
              r.trial
                ? methodName[r.trial.method]
                : `${r.clients.length ? `${aggregation(r.config)} · ` : ""}${r.config.model}`,
          },
          {
            title: "训练电芯",
            align: "right",
            width: 82,
            render: (_, r) => (isEvaluation(r.config) ? "—" : count(r.counts.train)),
          },
          ...Array.from(metrics, ([key, metric]) => ({
            key,
            title:
              metric.type === "accuracy" && metric.k != null
                ? `${metricTitle(metric)} · ±${Number((100 * metric.k).toPrecision(10))}%`
                : metricTitle(metric),
            align: "right" as const,
            render: (_: unknown, r: RunReport) =>
              scoreText(r.metrics?.requested.find((m) => metricKey(m) === key)?.value, ""),
          })),
          ...(intervals
            ? [
                {
                  title: "区间覆盖",
                  align: "right" as const,
                  render: (_: unknown, r: RunReport) => scoreText(r.metrics?.coverage, "%"),
                },
                {
                  title: "平均宽度",
                  align: "right" as const,
                  render: (_: unknown, r: RunReport) => decimal(r.metrics?.meanWidth),
                },
              ]
            : []),
        ]}
      />
    )
  }
  return (
    <div className="result-measures">
      {runs.map((r) => (
        <div key={r.id}>
          <h2>
            R{r.number} · {!!r.clients.length && `${aggregation(r.config)} · `}
            {r.trial ? methodName[r.trial.method] : isEvaluation(r.config) ? r.name : r.config.model}
          </h2>
          {r.metrics ? (
            <dl>
              {r.metrics.requested.map((m) => (
                <div key={m.name}>
                  <dt>{metricTitle(m)}</dt>
                  <dd>{scoreText(m.value, "")}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="context">无有效 EOL，仅显示预测。</p>
          )}
          {r.metrics?.coverage != null && (
            <div className="context">
              区间覆盖 {decimal(r.metrics.coverage)}% · 平均宽度 {decimal(r.metrics.meanWidth)} 圈
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
