import { Table } from "antd"
import { aggregation } from "../../../contracts/compute/federation"
import { methodName } from "../../../contracts/compute/transfer"
import { isEvaluation } from "../../../contracts/http/experiments"
import type { RunReport } from "../../../contracts/http/runs"
import { count, decimal, signed } from "../../ui/format"

export function Measures({ runs }: { runs: RunReport[] }) {
  if (runs.length > 2) {
    const base = runs[0]
    const mae = base?.metrics?.mae
    return (
      <>
        <Table<RunReport>
          size="small"
          rowKey="id"
          dataSource={runs}
          pagination={false}
          scroll={{ x: 850 }}
          columns={[
            { title: "运行", width: 70, render: (_, r) => `R${r.number}` },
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
            { title: "MAE", align: "right", width: 85, render: (_, r) => decimal(r.metrics?.mae) },
            { title: "RMSE", align: "right", width: 85, render: (_, r) => decimal(r.metrics?.rmse) },
            {
              title: "MAPE",
              align: "right",
              width: 90,
              render: (_, r) => (r.metrics ? `${decimal(r.metrics.mape)}%` : "—"),
            },
            {
              title: `较 R${base?.number} 降低`,
              align: "right",
              width: 106,
              render: (_, r) => (r !== base && mae != null && r.metrics ? signed(mae - r.metrics.mae) : "—"),
            },
            {
              title: "区间覆盖",
              align: "right",
              width: 86,
              render: (_, r) => (r.metrics?.coverage == null ? "—" : `${decimal(r.metrics.coverage)}%`),
            },
            { title: "平均宽度", align: "right", width: 86, render: (_, r) => decimal(r.metrics?.meanWidth) },
          ]}
        />
        <p className="fine-print">
          降低量为当前 R{base?.number} 的 MAE 减该行 MAE，正值表示该行误差较小。单位为圈。点击图例可隐藏重叠的点。
        </p>
      </>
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
              <div>
                <dt>MAE · 圈</dt>
                <dd>{decimal(r.metrics?.mae)}</dd>
              </div>
              <div>
                <dt>RMSE · 圈</dt>
                <dd>{decimal(r.metrics?.rmse)}</dd>
              </div>
              <div>
                <dt>MAPE</dt>
                <dd>{decimal(r.metrics?.mape)}%</dd>
              </div>
            </dl>
          ) : (
            <p className="context">无有效 EOL，仅显示预测。</p>
          )}
          {r.metrics?.requested
            ?.filter((m) => !["mae", "rmse", "mape"].includes(m.name))
            .map((m) => (
              <div className="context" key={m.name}>
                {m.name} · {decimal(m.value)}
                {m.percent ? "%" : ""}
              </div>
            ))}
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
