import { Pagination } from "antd"
import { decimal } from "../../ui/format"
import { type ChartRows, usePlotPage } from "./predictionPlots"

export function Intervals({ rows, models, onPick, selected }: ChartRows) {
  const hasIntervals = models.some((model) => model.hasIntervals)
  const { items, options } = usePlotPage(rows, Math.max(3, Math.floor(10 / models.length)), selected)
  const visible = items.flatMap((row) =>
    models.flatMap((model) => {
      const value = model.values.get(row.digest)
      return value ? [{ row, value, model }] : []
    }),
  )
  const values = visible.flatMap(({ value: v }) => [v.actual, v.estimate, v.lower, v.upper].filter((x) => x !== null))
  const low = Math.floor(Math.min(...values)),
    high = Math.max(Math.ceil(Math.max(...values)), low + 1)
  const position = (v: number) => `${((v - low) * 100) / (high - low)}%`
  return (
    <>
      <div className="run-row plot-description">
        <span>◆ 实际 EOL　● 预测 EOL（圈）{hasIntervals && "　横条为 P5–P95"}</span>
        <Pagination size="small" {...options} />
      </div>
      <div className="interval-view" data-intervals={hasIntervals}>
        <div className="interval-entry context">
          <span>电池</span>
          <span>实验</span>
          <div className="interval-axis">
            <span>{low}</span>
            <span>{decimal((low + high) / 2)}</span>
            <span>{high}</span>
          </div>
          <span>实际</span>
          <span>预测</span>
          {hasIntervals && <span>90% 区间</span>}
        </div>
        {visible.map(({ row, model, value: { actual, estimate, lower, upper } }) => {
          const outside = actual != null && lower != null && upper != null && (actual < lower || actual > upper)
          return (
            <button
              key={row.digest + model.run.id}
              type="button"
              className="interval-entry"
              onClick={() => onPick(row.digest)}
              data-selected={selected === row.digest}
              title={`${row.group}/${row.name}`}
            >
              <span className="truncate">{row.name}</span>
              <span className="truncate" title={model.label} style={{ color: model.color }}>
                {model.label}
              </span>
              <span className="interval-track">
                {lower != null && upper != null && (
                  <span
                    style={{
                      background: model.color,
                      left: position(lower),
                      width: `${((upper - lower) * 100) / (high - low)}%`,
                    }}
                    className="interval-band"
                  />
                )}
                {actual !== null && <span className="interval-truth" style={{ left: position(actual) }} />}
                <span className="interval-estimate" style={{ left: position(estimate), background: model.color }} />
              </span>
              <span>{actual ?? "—"}</span>
              <span>{decimal(estimate)}</span>
              {hasIntervals && (
                <span className={outside ? "caution" : ""}>
                  {lower != null && upper != null ? `${decimal(lower)} – ${decimal(upper)}` : "—"}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </>
  )
}
