import { Checkbox, Segmented, Select } from "antd"
import { BarChart, BoxplotChart } from "echarts/charts"
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components"
import { init, use } from "echarts/core"
import { CanvasRenderer } from "echarts/renderers"
import { useEffect, useMemo, useRef, useState } from "react"
import type { FeatureProfile, StudyReport } from "../../../contracts/http/studies"
import { seriesStyle } from "../../charts/series"
import { palette } from "../../ui/theme"
import { featureName, groupLabels, number } from "./format"
import { StudyTable } from "./StudyTable"

use([BarChart, BoxplotChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer])

function DistributionChart({
  item,
  labels,
  groups,
  boxes,
  bins,
  dark,
  normalize,
}: {
  item: FeatureProfile
  labels: Record<string, string>
  groups: boolean
  boxes: boolean
  bins: number
  dark: boolean
  normalize: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!ref.current) return
    const chart = init(ref.current)
    const theme = palette(dark)
    const step = 48 / bins
    const names = Array.from(
      { length: bins },
      (_, i) => `${number(item.edges[i * step])} ~ ${number(item.edges[(i + 1) * step])}`,
    )
    const base = {
      axisLabel: { color: theme.muted, hideOverlap: true },
      axisLine: { lineStyle: { color: theme.line } },
      splitLine: { lineStyle: { color: theme.line } },
    }
    const distributions = (groups ? item.distributions.slice(2) : item.distributions.slice(0, 2)).flatMap(
      ({ stats, ...d }) => (stats?.n ? [{ ...d, stats }] : []),
    )
    const series = distributions.map(({ key, counts, stats }, i) => {
      const style = { color: seriesStyle(i, dark).color, opacity: 0.88 }
      const values = Array.from({ length: bins }, (_, j) =>
        counts.slice(j * step, (j + 1) * step).reduce((sum, x) => sum + x, 0),
      )
      return {
        name: labels[key],
        type: "bar",
        itemStyle: style,
        data: values.map((n) => (normalize ? Number(((100 * n) / stats.n).toFixed(2)) : n)),
      }
    })
    chart.setOption({
      animation: false,
      tooltip: {
        renderMode: "richText",
        trigger: "axis",
        confine: true,
        backgroundColor: theme.surface,
        borderColor: theme.line,
        textStyle: { color: theme.text, fontSize: 12 },
      },
      legend: { type: "scroll", show: !boxes, top: 2, textStyle: { color: theme.text } },
      grid: { top: 54, right: 28, left: 64, bottom: boxes ? 85 : 102 },
      xAxis: {
        ...base,
        type: "category",
        data: boxes ? series.map((s) => s.name) : names,
        axisLabel: {
          color: theme.muted,
          rotate: boxes && series.length < 3 ? 0 : 26,
          hideOverlap: true,
          overflow: "truncate",
          width: 138,
        },
      },
      yAxis: {
        ...base,
        type: "value",
        scale: boxes,
        name: boxes ? "特征值" : normalize ? "占比 (%)" : "样本数",
        nameTextStyle: { color: theme.muted },
      },
      series: boxes
        ? [
            {
              type: "boxplot",
              data: distributions.map(({ stats }, i) => ({
                value: [stats.min, stats.q1, stats.median, stats.q3, stats.max],
                itemStyle: { borderColor: series[i]?.itemStyle.color, color: theme.chrome },
              })),
            },
          ]
        : series,
    })
    const observer = new ResizeObserver(() => {
      if (ref.current?.clientWidth) chart.resize()
    })
    observer.observe(ref.current)
    return () => {
      observer.disconnect()
      chart.dispose()
    }
  }, [item, labels, groups, boxes, bins, dark, normalize])
  return <div className="study-plot" ref={ref} role="img" aria-label={boxes ? "特征箱线图" : "特征直方图"} />
}

export function Distributions({
  data,
  features,
  item,
  onChange,
  dark,
}: {
  data: StudyReport
  features: FeatureProfile[]
  item: FeatureProfile
  onChange: (name: string) => void
  dark: boolean
}) {
  const [scope, setScope] = useState("按域")
  const [view, setView] = useState("直方图")
  const [bins, setBins] = useState(12)
  const [normalize, setNormalize] = useState(true)
  const labels = useMemo<Record<string, string>>(
    () => ({ ...groupLabels(data.groups), source: "全部源域", target: "全部目标域" }),
    [data.groups],
  )
  const groups = scope === "按分组"
  const boxes = view === "箱线图"
  return (
    <>
      <div className="study-row">
        <Select
          className="study-family"
          aria-label="单特征"
          showSearch={{ optionFilterProp: "label" }}
          value={item.name}
          onChange={onChange}
          options={features.map((f) => ({
            value: f.name,
            label: featureName(f.name) === f.name ? f.name : `${featureName(f.name)} · ${f.name}`,
          }))}
        />
        <Segmented size="small" value={scope} onChange={setScope} options={["按域", "按分组"]} />
        <Segmented size="small" value={view} onChange={setView} options={["直方图", "箱线图"]} />
      </div>
      {!boxes && (
        <div className="study-row">
          <span>直方图分箱</span>
          <Select
            aria-label="直方图分箱数"
            value={bins}
            size="small"
            options={[6, 8, 12, 16, 24, 48].map((value) => ({ value, label: `${value} 箱` }))}
            onChange={setBins}
          />
          <Checkbox checked={normalize} onChange={(e) => setNormalize(e.target.checked)}>
            按各组有效样本数归一化
          </Checkbox>
        </div>
      )}
      <DistributionChart
        item={item}
        labels={labels}
        groups={groups}
        boxes={boxes}
        bins={bins}
        dark={dark}
        normalize={normalize}
      />
      <p className="context">
        {boxes
          ? "箱体展示第 25、50、75 百分位，须线到最小值和最大值。"
          : "各组使用相同的分箱边界，最后一箱包含上边界。"}
      </p>
      <StudyTable
        rowKey="key"
        minWidth={530}
        dataSource={groups ? item.distributions.slice(2) : item.distributions.slice(0, 2)}
        columns={[
          { title: "分组", dataIndex: "key", render: (key: string) => labels[key] },
          ...Object.entries({
            n: "样本数",
            mean: "均值",
            median: "中位数",
            std: "标准差",
            min: "最小值",
            max: "最大值",
          }).map(([key, title]) => ({ title, dataIndex: ["stats", key], render: number })),
        ]}
      />
    </>
  )
}
