import { Pagination, Segmented } from "antd"
import { useMemo, useState } from "react"
import { decimal } from "../../ui/format"
import { relativeError } from "./comparison"
import { type ChartRows, usePlotPage } from "./predictionPlots"

export function Errors({ rows, models, selected, onPick, threshold }: ChartRows & { threshold?: number }) {
  const [sort, setSort] = useState("最大误差降序")
  const sorted = useMemo(() => {
    const scores = rows.map((row) => {
      const values = models.map((m) => relativeError(m.values.get(row.digest)))
      const errors = values.filter((v) => v !== null)
      return {
        row,
        digest: row.digest,
        values,
        worst: errors.length ? Math.max(...errors) : -1,
        best: Math.min(...errors),
      }
    })
    return scores.sort((a, b) =>
      sort === "实际 EOL 升序" ? (a.row.actual ?? Infinity) - (b.row.actual ?? Infinity) : b.worst - a.worst,
    )
  }, [rows, models, sort])
  const { items, options } = usePlotPage(sorted, 12, selected)
  return (
    <>
      <div className="run-row plot-description">
        <Segmented
          size="small"
          aria-label="热图电池排序"
          value={sort}
          options={["最大误差降序", "实际 EOL 升序"]}
          onChange={setSort}
        />
        <span>
          相对误差{threshold != null && ` · 绿色 ≤ ${threshold}% · 橙色 > ${threshold}%`}
          {models.length > 1 && " · ★ 当前最低"}
        </span>
        <Pagination size="small" {...options} />
      </div>
      <div className="heatmap-scroll">
        <table className="prediction-heatmap" aria-label="各模型逐电池相对误差">
          <thead>
            <tr>
              <th>电池</th>
              <th>实际 EOL</th>
              {models.map((m) => (
                <th key={m.run.id} title={m.run.name}>
                  R{m.run.number}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map(({ row, values, best }) => {
              return (
                <tr key={row.digest} data-selected={selected === row.digest}>
                  <th scope="row">
                    <button
                      type="button"
                      className="link truncate"
                      title={`${row.group}/${row.name}`}
                      onClick={() => onPick(row.digest)}
                    >
                      {row.name}
                    </button>
                  </th>
                  <td>{row.actual ?? "—"}</td>
                  {models.map((m, i) => {
                    const value = values[i]
                    const color =
                      value == null || threshold == null ? "muted" : value <= threshold ? "success" : "warning"
                    const detail = `R${m.run.number} 预测 ${decimal(m.values.get(row.digest)?.estimate)} 圈`
                    return (
                      <td key={m.run.id}>
                        <button
                          type="button"
                          title={detail}
                          aria-label={`${row.name} ${detail}${value == null ? "，缺少真值" : `，误差 ${decimal(value)}%`}`}
                          onClick={() => onPick(row.digest)}
                          style={{
                            backgroundColor: `color-mix(in srgb, var(--${color}) ${value == null ? 6 : 14 + Math.min(value * 0.4, 25)}%,var(--surface))`,
                          }}
                        >
                          {models.length > 1 && value === best ? "★ " : ""}
                          {value == null ? "—" : `${decimal(value)}%`}
                        </button>
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}
