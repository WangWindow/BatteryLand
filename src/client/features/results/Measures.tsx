import { Table } from "antd"
import { aggregation } from "../../../contracts/compute/federation"
import { metricKey } from "../../../contracts/compute/metrics"
import { methodName } from "../../../contracts/compute/transfer"
import { deviceName } from "../../../contracts/http/devices"
import { isEvaluation, modelLabel } from "../../../contracts/http/experiments"
import type { RunReport } from "../../../contracts/http/runs"
import { count, decimal } from "../../ui/format"
import { comparisonMetric, scoreText } from "../../ui/metrics"
import { comparisonLabel } from "../runs/queries"

export function timing(run: RunReport) {
  const data = run.inference
  if (!data) return "—"
  const gpu = run.environment.gpu
  const device = gpu ? `CUDA ${gpu.index} · ${gpu.name}` : deviceName(run.config.device)
  return (
    <span title={`${device} · 预热 ${data.warmup} 次 · ${count(data.samples)} 次单样本推理，不含读取和预处理`}>
      {gpu ? `CUDA ${gpu.index}` : device} · {data.medianMs.toFixed(3)} / {data.p95Ms.toFixed(3)} ms
    </span>
  )
}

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
          { title: "实验", width: 210, fixed: "start", ellipsis: true, render: (_, r) => comparisonLabel(r, runs) },
          {
            title: "模型或策略",
            width: 195,
            ellipsis: true,
            render: (_, r) =>
              r.trial
                ? methodName[r.trial.method]
                : `${r.clients.length ? `${aggregation(r.config)} · ` : ""}${modelLabel(r.config)}`,
          },
          {
            title: "训练电芯",
            align: "right",
            width: 82,
            render: (_, r) => (isEvaluation(r.config) ? "—" : count(r.counts.train)),
          },
          ...Array.from(metrics, ([key, metric]) => ({
            key,
            title: comparisonMetric(metric),
            align: "right" as const,
            render: (_: unknown, r: RunReport) =>
              scoreText(r.metrics?.requested.find((m) => metricKey(m) === key)?.value, ""),
          })),
          ...(runs.some((r) => r.inference)
            ? [
                {
                  title: "单次推理 · 中位数 / P95",
                  align: "right" as const,
                  render: (_: unknown, r: RunReport) => timing(r),
                },
              ]
            : []),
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
          <h2>{runs.length > 1 ? comparisonLabel(r, runs) : "评估指标"}</h2>
          {r.inference && (
            <p className="context">
              {modelLabel(r.config)}
              <br />
              单次推理 · 中位数 / P95
              <br />
              {timing(r)}
            </p>
          )}
          {r.metrics ? (
            <dl>
              {r.metrics.requested.map((m) => (
                <div key={m.name}>
                  <dt>{comparisonMetric(m)}</dt>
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
