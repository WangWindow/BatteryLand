import { Empty, InputNumber, Segmented, Table, type TableProps } from "antd"
import { useMemo, useState } from "react"
import { methodName } from "../../../contracts/compute/transfer"
import { type Line, LinePlot } from "../../charts/curves/LinePlot"
import { count, decimal } from "../../ui/format"
import { cellColor } from "../data/measurements"
import type { LearningCurve } from "./learning"

interface Props {
  dark: boolean
  curves: LearningCurve[]
  pool: number
  target: number | null
  onTarget: (value: number | null) => void
  onOpen: (id: string) => void
}
const plots = { validation: "验证 MAE", test: "测试 MAE", gain: "测试收益" }
type Plot = keyof typeof plots
const portion = (fraction: number) => `${Number((100 * fraction).toFixed(1))}%`

export default function LearningCurves({ dark, curves, pool, target, onTarget, onOpen }: Props) {
  const [measure, setMeasure] = useState<Plot>("validation")
  const [cursor, setCursor] = useState<number>()
  const lines = useMemo(
    () =>
      curves
        .map<Line>(({ method, samples }, index) => ({
          id: method,
          label: methodName[method],
          color: cellColor(index, dark),
          unit: "圈",
          points: samples.map((s) => [s.size, s[measure].mean]),
          sampleSD: new Map(samples.map((s) => [s.size, s[measure].sampleSD])),
          dashed: method === "scratch",
        }))
        .filter((l) => l.points.some((p) => p[1] !== null)),
    [curves, measure, dark],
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
          <button type="button" className="link" title={`查看 R${run.number} 结果`} onClick={() => onOpen(run.id)}>
            {decimal(value)} 圈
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
          <button type="button" className="link" title={`查看 R${run.number} 结果`} onClick={() => onOpen(run.id)}>
            {count(hit.size)} 块 · {portion(hit.fraction)}
          </button>
        )
      },
    },
    { title: "达标时验证 MAE", width: 144, align: "right", render: (_, r) => decimal(r.reached?.validation.mean) },
  ]
  return (
    <>
      <div className="run-row report-heading">
        <Segmented<Plot>
          aria-label="按样本量比较的指标"
          options={(Object.keys(plots) as Plot[]).map((value) => ({ value, label: plots[value] }))}
          value={measure}
          onChange={setMeasure}
        />
        <span className="spacer" />
        <label htmlFor="validation-goal">验证 MAE ≤</label>
        <InputNumber<number>
          id="validation-goal"
          min={0}
          max={1000000}
          precision={2}
          controls={false}
          value={target}
          onChange={onTarget}
          placeholder="可选目标"
          suffix="圈"
          style={{ width: 116 }}
        />
      </div>
      {aggregate && (
        <p className="fine-print">
          曲线取 {selected.seeds.length} 个种子的均值，表中列出均值 ±
          样本标准差（圈）。仅在对应各次运行均完成后汇总。选择单个种子可查看具体运行。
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
          {plots[measure]}（圈）·{" "}
          {measure === "gain" ? "从头训练减去微调的测试误差，正值表示有收益。" : "虚线表示从头训练。"}{" "}
          点击图中位置切换样本量。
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
      <p className="fine-print">
        达标按未舍入的验证误差{aggregate ? "均值" : ""}
        判定。只比较已完成的实测样本量，不在两组之间估算。连线仅用于读图。
        {aggregate ? "点击达标样本量可定位到对应位置。" : "点击数值可查看对应运行。"}
      </p>
    </>
  )
}
