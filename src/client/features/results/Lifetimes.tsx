import { useQuery } from "@tanstack/react-query"
import { Button, Pagination, Spin } from "antd"
import { useMemo } from "react"
import type { Estimate } from "../../../contracts/http/runs"
import { LinePlot } from "../../charts/curves/LinePlot"
import { decimal } from "../../ui/format"
import { palette } from "../../ui/theme"
import { trajectoriesQuery } from "../overview/queries"
import { capacityPoints, closestRecord } from "../overview/trajectory"
import { type ChartRows, type ModelSeries, usePlotPage } from "./predictionPlots"

interface View {
  dark: boolean
  onInspect: (row: Estimate, record?: number) => void
}

function CellLife({ row, dark, models, onInspect }: { row: Estimate; models: ModelSeries[] } & View) {
  const { data, isPending, error, refetch } = useQuery(trajectoriesQuery([row.digest], true))
  const curve = data?.[0]
  const nominal = curve?.nominalAh
  const rated = nominal != null && nominal > 0
  const baseline = rated ? nominal : curve?.firstAh
  const theme = palette(dark)
  const graph = useMemo(() => {
    if (!curve || !baseline) return null
    const points = capacityPoints(curve, baseline / 100, null)
    if (!points.length) return null
    const markers = models.flatMap((model) => {
      const value = model.values.get(row.digest)
      return value ? [{ x: value.estimate, symbol: model.symbol, color: model.color }] : []
    })
    if (row.actual != null) markers.push({ x: row.actual, symbol: "emptyDiamond", color: theme.text })
    let min = Infinity,
      max = -Infinity
    for (const [x] of points) {
      min = Math.min(x, min)
      max = Math.max(x, max)
    }
    for (const { x } of markers) {
      min = Math.min(x, min)
      max = Math.max(x, max)
    }
    const pad = Math.max(1, Math.ceil((max - min) * 0.04))
    return {
      min: min >= 0 ? Math.max(0, Math.floor(min) - pad) : Math.floor(min) - pad,
      max: Math.ceil(max) + pad,
      markers,
      lines: [{ id: row.digest, points, label: "SOH", color: theme.success, unit: "%" }],
    }
  }, [curve, models, row, theme, baseline])
  return (
    <section className="life-chart">
      <div className="run-row">
        <button
          type="button"
          className="link truncate"
          title={`${row.group}/${row.name}`}
          onClick={() => onInspect(row)}
        >
          {row.name}
        </button>
        <span className="context">{baseline ? `${rated ? "标称" : "首个有效"}容量 ${decimal(baseline)} Ah` : ""}</span>
      </div>
      <div className="run-row life-markers">
        <span>◇ 实际 {row.actual ?? "—"}</span>
        {models.map((m) => (
          <span key={m.run.id} style={{ color: m.color }}>
            {m.glyph} R{m.run.number} {decimal(m.values.get(row.digest)?.estimate)}
          </span>
        ))}
      </div>
      {isPending ? (
        <Spin />
      ) : error ? (
        <p className="negative">
          {error.message}{" "}
          <Button size="small" onClick={() => void refetch()}>
            重试
          </Button>
        </p>
      ) : graph && curve ? (
        <LinePlot
          {...graph}
          dark={dark}
          axis="循环号"
          active
          onPick={(x) => {
            const record = closestRecord(curve, x)
            if (record !== undefined) onInspect(row, record)
          }}
        />
      ) : (
        <p className="context">缺少有效容量或未找到同一文件的索引。可在数据概览中补建索引。</p>
      )}
    </section>
  )
}

export default function Lifetimes({ rows, models, dark, selected, onInspect }: ChartRows & View) {
  const { items, options } = usePlotPage(rows, 4, selected)
  return (
    <>
      <div className="run-row plot-description">
        <span>
          SOH 为当圈最大放电容量与标称容量的比值，缺失标称容量时使用首个有效容量。竖线为寿命位置，点击曲线查看对应循环。
        </span>
        <Pagination size="small" {...options} />
      </div>
      <div className="life-grid">
        {items.map((row) => (
          <CellLife key={row.digest} row={row} models={models} dark={dark} onInspect={onInspect} />
        ))}
      </div>
    </>
  )
}
