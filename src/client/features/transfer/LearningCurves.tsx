import { Empty, InputNumber, Segmented, Table, type TableProps } from "antd"
import { useMemo, useState } from "react"
import { metricLabel, metricUnit } from "../../../contracts/compute/metrics"
import { methodName } from "../../../contracts/compute/transfer"
import type { MetricSpec } from "../../../contracts/http/experiments"
import { type Line, LinePlot } from "../../charts/curves/LinePlot"
import { count, decimal } from "../../ui/format"
import { cellColor } from "../data/measurements"
import type { LearningCurve } from "./learning"

interface Props {
  dark: boolean
  metric: MetricSpec
  higher: boolean
  curves: LearningCurve[]
  pool: number
  target: number | null
  onTarget: (value: number | null) => void
  onOpen: (id: string) => void
}
type Plot = "validation" | "test" | "gain"
const portion = (fraction: number) => `${Number((100 * fraction).toFixed(1))}%`

export default function LearningCurves({ dark, curves, metric, higher, pool, target, onTarget, onOpen }: Props) {
  const [plot, setMeasure] = useState<Plot>("validation")
  const hasBaseline = curves.some((c) => c.method === "scratch" && c.samples.some((s) => s.test.mean !== null))
  const measure = plot === "gain" && !hasBaseline ? "validation" : plot
  const name = metricLabel(metric)
  const plots = { validation: `验证 ${name}`, test: `测试 ${name}`, gain: "测试收益" }
  const unit = metricUnit(metric, measure === "gain")
  const [cursor, setCursor] = useState<number>()
  const lines = useMemo(
    () =>
      curves
        .map<Line>(({ method, samples }, index) => ({
          id: method,
          label: methodName[method],
          color: cellColor(index, dark),
          unit,
          points: samples.map((s) => [s.size, s[measure].mean]),
          sampleSD: new Map(samples.map((s) => [s.size, s[measure].sampleSD])),
          dashed: method === "scratch",
        }))
        .filter((l) => l.points.some((p) => p[1] !== null)),
    [curves, measure, dark, unit],
  )
  const choices = curves[0]?.samples ?? []
  const selected = choices.find((s) => s.size === cursor) ?? choices[0]
  const last = choices.at(-1)
  if (!selected || !last) return null
  const aggregate = selected.seeds.length > 1
  const columns: TableProps<LearningCurve>["columns"] = [
    {
      title: "策略",
      width: 192,
      render: (_, r, i) => (
        <span>
          <span style={{ color: cellColor(i, dark) }}>●</span> {methodName[r.method]}
        </span>
      ),
    },
    {
      title: `${selected.size} 块 · ${plots[measure]}`,
      width: aggregate ? 182 : 137,
      align: "right",
      render: (_, r) => {
        const point = r.samples.find((s) => s.size === selected.size)
        if (!point || (measure === "gain" && r.method === "scratch")) return "—"
        const { mean: value, sampleSD, available } = point[measure]
        if (value === null) return aggregate ? `${available} / ${selected.seeds.length} 组有效` : "—"
        if (aggregate) return `${decimal(value)} ± ${decimal(sampleSD)}`
        const run = point.run
        if (!run) return "—"
        return (
          <button type="button" className="link" title={"查看此项结果"} onClick={() => onOpen(run.id)}>
            {decimal(value)} {unit}
          </button>
        )
      },
    },
    {
      title: "验证达标最少电芯",
      width: 157,
      align: "right",
      render: (_, r) => {
        if (target === null) return "未设目标"
        const hit = r.reached
        if (!hit) return r.samples.some((s) => s.validation.mean === null) ? "暂无达标记录" : "未达标"
        const run = hit.run
        if (!run)
          return (
            <button type="button" className="link" onClick={() => setCursor(hit.size)}>
              {count(hit.size)} 块 · {portion(hit.fraction)}
            </button>
          )
        return (
          <button type="button" className="link" title={"查看此项结果"} onClick={() => onOpen(run.id)}>
            {count(hit.size)} 块 · {portion(hit.fraction)}
          </button>
        )
      },
    },
    { title: `达标时验证 ${name}`, width: 144, align: "right", render: (_, r) => decimal(r.reached?.validation.mean) },
  ]
  return (
    <>
      <div className="run-row report-heading">
        <Segmented<Plot>
          aria-label="按样本量比较的指标"
          options={(Object.keys(plots) as Plot[])
            .filter((value) => value !== "gain" || hasBaseline)
            .map((value) => ({ value, label: plots[value] }))}
          value={measure}
          onChange={setMeasure}
        />
        <span className="spacer" />
        <label htmlFor="validation-goal">
          验证 {name} {higher ? "≥" : "≤"}
        </label>
        <InputNumber<number>
          id="validation-goal"
          min={0}
          max={metric.type === "accuracy" ? 100 : undefined}
          precision={2}
          controls={false}
          value={target}
          onChange={onTarget}
          placeholder="可选目标"
          suffix={metricUnit(metric)}
          style={{ width: 116 }}
        />
      </div>
      {aggregate && (
        <p className="fine-print">
          曲线取 {selected.seeds.length} 个种子的均值，表中列出均值 ± 样本标准差（{unit}）。
        </p>
      )}
      {lines.length > 0 ? (
        <LinePlot
          dark={dark}
          active
          lines={lines}
          axis="目标训练电芯数"
          min={choices[0]?.size ?? 1}
          max={last.size}
          cursor={selected.size}
          reference={measure === "gain" ? 0 : measure === "validation" ? (target ?? undefined) : undefined}
          onPick={(x) =>
            setCursor(choices.reduce((a, b) => (Math.abs(a.size - x) <= Math.abs(b.size - x) ? a : b)).size)
          }
        />
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无已完成的可比结果" />
      )}
      <div className="run-row report-heading">
        <strong>
          目标训练电芯 {selected.size} / {count(pool)} 块 · {portion(selected.fraction)}
        </strong>
        <span className="context">
          {plots[measure]}（{unit}）
          {hasBaseline && (measure === "gain" ? " · 相对从头训练的改进" : " · 虚线为从头训练")}
        </span>
      </div>
      <Table<LearningCurve>
        rowKey="method"
        size="small"
        columns={columns}
        scroll={{ x: aggregate ? 687 : 630 }}
        pagination={false}
        dataSource={curves}
      />
      <p className="fine-print">仅按已完成的验证{aggregate ? "均值" : "结果"}判定达标。</p>
    </>
  )
}
