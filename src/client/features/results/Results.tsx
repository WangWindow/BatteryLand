import { Alert, App, Checkbox, Empty, Input, Segmented, Select, Table, type TableProps } from "antd"
import { Search } from "lucide-react"
import { useMemo, useState } from "react"
import { clientLabel, isFederated } from "../../../contracts/compute/federation"
import { metricLabel, relativeTolerance } from "../../../contracts/compute/metrics"
import type { IndexedFile } from "../../../contracts/http/data"
import { isEvaluation, isOnnx, predictionRange } from "../../../contracts/http/experiments"
import type { Estimate, RunDetail, RunReport } from "../../../contracts/http/runs"
import { request } from "../../api/http"
import { comparisonLabel } from "../runs/queries"
import { ComparisonScores } from "./ComparisonScores"
import { Errors } from "./Errors"
import { Intervals } from "./Intervals"
import { modelSeries } from "./predictionPlots"
import "./results.css"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { count, decimal, predictionLabel, signed } from "../../ui/format"
import { absoluteError, align, errorReduction, intersectReports, pairPredictions, relativeError } from "./comparison"
import { ExportPredictions } from "./ExportPredictions"
import { Measures } from "./Measures"

const Lifetimes = feature(() => import("./Lifetimes"))
const Scatter = feature(() => import("../../charts/Scatter"))

export type PreviewEstimate = (source: string, file: IndexedFile, cycle: number, digest: string) => void

interface Props {
  run: RunDetail
  peers: RunReport[]
  dark: boolean
  onPreview: PreviewEstimate
}

export function Results({ run, peers, dark, onPreview }: Props) {
  const [partial, setPartial] = useState(false)
  const comparison = useMemo(() => align(run, peers), [run, peers])
  const matching = useMemo(
    () => [run, ...comparison.filter((c) => !c.excluded.length).map((c) => c.report)],
    [comparison, run],
  )
  const subset = useMemo(
    () => (comparison.some((item) => item.compatible && item.excluded.length) ? intersectReports(run, comparison) : []),
    [run, comparison],
  )
  const intersection = partial && subset.length > 0
  const runs = intersection ? subset : matching
  const base = runs[0] ?? run
  const group = [run, ...peers]
  const original = new Map(group.map((r) => [r.id, r]))
  const omitted = new Set<string>()
  if (intersection) {
    for (const item of runs) {
      const scores = new Set(item.metrics?.requested.map((m) => m.name))
      for (const metric of original.get(item.id)?.metrics?.requested ?? []) {
        if (!scores.has(metric.name)) omitted.add(metricLabel(metric))
      }
    }
  }
  return (
    <>
      {comparison.some((item) => item.compatible && item.excluded.length > 0) && (
        <div className="run-row">
          <Checkbox checked={intersection} disabled={!subset.length} onChange={(e) => setPartial(e.target.checked)}>
            仅比较共同电池
          </Checkbox>
          <span className="context">
            {subset[0]
              ? `各实验共有 ${count(subset[0].estimates.length)} 块文件内容和真实标签一致的电池`
              : "所选实验之间没有标签一致的共同电池"}
          </span>
        </div>
      )}
      {comparison
        .filter((item) => item.excluded.length && !(intersection && item.compatible))
        .map((c) => (
          <Alert
            key={c.report.id}
            type="warning"
            showIcon
            title={`「${comparisonLabel(c.report, group)}」 未纳入直接对照 · 内容与标签一致 ${count(c.common)} 块。${c.excluded.join("，")}。`}
          />
        ))}
      {runs.length > 1 && (
        <p className="fine-print">
          {intersection
            ? `按 ${count(base.estimates.length)} 块共同电芯比较。已排除 · ${runs.map((r) => `${comparisonLabel(r, group)} ${count((original.get(r.id)?.estimates.length ?? r.estimates.length) - r.estimates.length)} 条`).join("，")}。`
            : `已按内容和标签对齐 ${count(run.estimates.length)} 块评估电芯。`}
          {!!omitted.size && `部分指标仅提供整组结果 · ${[...omitted].join("、")}。`}
          {comparison
            .filter((c) => (intersection ? c.compatible : !c.excluded.length) && c.differences.length)
            .map((c) => `「${comparisonLabel(c.report, group)}」 的${c.differences.join("、")}不同。`)
            .join("")}
        </p>
      )}
      <Report
        key={run.id + String(intersection)}
        intersection={intersection}
        run={base}
        runs={runs}
        dark={dark}
        onPreview={onPreview}
      />
    </>
  )
}

function Report({
  run,
  runs,
  dark,
  onPreview,
  intersection,
}: Pick<Props, "dark" | "onPreview"> & { run: RunReport; runs: RunReport[]; intersection: boolean }) {
  const { message } = App.useApp()
  const { max: lastRecord } = predictionRange(run.config)
  const [text, setText] = useState("")
  const [selected, setSelected] = useState("")
  const [loading, setLoading] = useState("")
  const [scope, setScope] = useState("全部记录")
  const [client, setClient] = useState(0)
  const federation = isFederated(run.config) ? run.config : undefined
  const clients = federation
    ? run.clients.map((p, i) => ({ value: p.client, label: clientLabel(federation, i, p.dataset) }))
    : []
  const limits = [...new Set(run.config.metrics?.map(relativeTolerance).filter((value) => value !== undefined))]
  const [limitChoice, setLimitChoice] = useState<number>()
  const limit = limits.find((k) => k === limitChoice) ?? limits[0]
  const threshold = limit == null ? undefined : Number((100 * limit).toPrecision(10))
  const [chart, setChart] = useState("预测散点")
  const models = useMemo(() => modelSeries(runs, dark), [runs, dark])
  const hasIntervals = models.some((model) => model.hasIntervals)
  const [hidden, setHidden] = useState<string[]>([])
  const visible = useMemo(() => {
    const items = models.filter((m) => !hidden.includes(m.run.id))
    return items.length ? items : models
  }, [models, hidden])
  const evaluated = run.metrics ? (run.metrics.evaluated ?? run.estimates.length) : 0
  const missing = run.estimates.length - evaluated
  const [showAll, setShowAll] = useState(true)
  const ordinal = !evaluated || (missing > 0 && showAll)
  const predictions = useMemo(
    () =>
      models.slice(1).map((model) => ({
        ...pairPredictions(run, model.values),
        graph: isOnnx(run.config) || isOnnx(model.run.config),
        id: model.run.id,
        label: model.label,
      })),
    [run, models],
  )
  const needle = text.trim().toLowerCase()
  const rows = useMemo(
    () =>
      run.estimates.filter((p) => {
        if (client && p.client !== client) return false
        if (needle && !`${p.group}/${p.name}`.toLowerCase().includes(needle)) return false
        return (
          scope === "全部记录" ||
          (scope === "缺少真值" && p.actual == null) ||
          (scope === "超出阈值" &&
            (threshold == null || models.some((m) => (relativeError(m.values.get(p.digest)) ?? 0) > threshold)))
        )
      }),
    [run.estimates, models, scope, needle, threshold, client],
  )
  const plotted = useMemo(
    () =>
      visible.map((m) => ({
        styleIndex: models.indexOf(m),
        name: m.label,
        points: rows.flatMap((row, i) => {
          const value = m.values.get(row.digest)
          const x = ordinal ? i + 1 : row.actual
          return !value || x == null ? [] : [{ key: row.digest, name: row.name, x, y: value.estimate }]
        }),
      })),
    [visible, models, rows, ordinal],
  )
  const pick = (digest: string) => {
    const row = rows.find((r) => r.digest === digest)
    if (!row) return
    setSelected(digest)
    setText(row.name)
  }
  const inspect = async (row: Estimate, record = lastRecord - 1) => {
    setLoading(row.id)
    try {
      const file = await request<IndexedFile>(`runs/${run.id}/cells/${row.id}`)
      onPreview(row.sourceId ?? run.sourceId, file, record, row.digest)
    } catch (error) {
      if (error instanceof Error) message.error(error.message)
    } finally {
      setLoading("")
    }
  }
  const columns: NonNullable<TableProps<Estimate>["columns"]> = [
    {
      title: "电芯",
      dataIndex: "name",
      width: 225,
      ellipsis: true,
      render: (name: string, item) => (
        <button
          type="button"
          disabled={!!loading}
          title={`查看 ${name} 第 ${lastRecord} 条循环记录的信号`}
          className="link truncate"
          onClick={() => void inspect(item)}
        >
          {loading === item.id ? "正在定位…" : name}
        </button>
      ),
    },
    { title: "截止循环号", width: 108, align: "right", render: (_, item) => item.window?.last ?? "—" },
    {
      title: "实际 EOL",
      dataIndex: "actual",
      width: 100,
      align: "right",
      sorter: (a, b) => (a.actual ?? -1) - (b.actual ?? -1),
      render: (v: number | null) => (v == null ? "—" : v.toLocaleString("zh-CN", { maximumFractionDigits: 2 })),
    },
  ]
  const hasCycleNumber = run.estimates.some((row) => row.window?.last != null)
  if (!hasCycleNumber) columns.splice(1, 1)
  if (clients.length)
    columns.splice(1, 0, {
      title: "客户端",
      width: 145,
      ellipsis: true,
      render: (_, row) => clients.find((c) => c.value === row.client)?.label ?? "—",
    })
  for (const [index, model] of models.entries()) {
    const estimate = (row: Estimate) => model.values.get(row.digest)
    const error = (row: Estimate) => absoluteError(estimate(row))
    const relative = (row: Estimate) => relativeError(estimate(row))
    const children: NonNullable<TableProps<Estimate>["columns"]> = [
      {
        title: "预测 EOL",
        width: 108,
        align: "right",
        render: (_, row) => decimal(estimate(row)?.estimate),
      },
      {
        title: "绝对误差",
        width: 108,
        align: "right",
        sorter: (a, b) => (error(a) ?? -1) - (error(b) ?? -1),
        render: (_, row) => decimal(error(row)),
      },
      {
        title: "相对误差",
        align: "right",
        width: 115,
        sorter: (a, b) => (relative(a) ?? -1) - (relative(b) ?? -1),
        render: (_, row) => {
          const value = relative(row)
          return value == null ? (
            "—"
          ) : (
            <span className={threshold != null && value > threshold ? "caution" : ""}>{decimal(value)}%</span>
          )
        },
      },
    ]
    if (index && evaluated) {
      const reduction = (row: Estimate) => errorReduction(row, estimate(row))
      children.push({
        title: "误差减少",
        width: 115,
        align: "right",
        sorter: (a, b) => (reduction(a) ?? -Number.MAX_VALUE) - (reduction(b) ?? -Number.MAX_VALUE),
        render: (_, row) => {
          const value = reduction(row)
          return (
            <span
              className={value && value < 0 ? "caution" : undefined}
              title={value == null ? "缺少真值" : `${value} 圈`}
            >
              {signed(value)}
            </span>
          )
        },
      })
    }
    if (models.length === 1) columns.push(...children)
    else columns.push({ title: model.label, key: model.run.id, children })
  }
  if (!predictions.length && hasIntervals)
    columns.push(
      {
        title: "90% 分位区间",
        width: 182,
        align: "right",
        render: (_, { actual, lower, upper }) => {
          if (lower == null || upper == null) return "—"
          const outside = actual != null && (actual < lower || actual > upper)
          return <span className={outside ? "caution" : ""}>{`${decimal(lower)} – ${decimal(upper)}`}</span>
        },
      },
      {
        title: "覆盖",
        width: 68,
        align: "center",
        render: (_, { actual, lower, upper }) => {
          if (actual == null || lower == null || upper == null) return "—"
          return actual >= lower && actual <= upper ? "是" : "否"
        },
      },
    )
  return (
    <>
      {predictions.length > 0 && (!!evaluated || predictions.some((p) => p.graph)) && (
        <div className="paired-errors">
          <span className="context">逐电芯对比 · 基准「{models[0]?.label}」</span>
          {predictions.map(({ id, label, better, worse, tied, graph, meanDifference, largestDifference }) => (
            <span key={id}>
              <strong>{label}</strong>
              {!!evaluated && ` · 绝对误差减小 ${count(better)} · 增大 ${count(worse)} · 相同 ${count(tied)}`}
              {graph &&
                meanDifference != null &&
                ` · 预测绝对差均值 ${Number(meanDifference.toPrecision(4))} 圈 · 最大 ${Number(largestDifference.toPrecision(4))} 圈`}
            </span>
          ))}
        </div>
      )}
      {run.metrics?.aggregation === "per_window" && (
        <p className="fine-print">历史指标按每次观测计算，表格显示各电芯的平均预测。</p>
      )}
      {missing > 0 && (
        <p className="fine-print">
          共预测 {count(run.estimates.length)} 块电芯，{count(missing)} 块没有有效 EOL。
          {evaluated ? `误差只按 ${count(evaluated)} 块有真值的电芯计算。` : "无法计算误差指标。"}
        </p>
      )}
      <div className="run-row report-controls">
        <Segmented
          size="small"
          aria-label="结果图"
          value={chart}
          onChange={setChart}
          options={[
            "预测散点",
            { label: hasIntervals ? "预测区间" : "预测值对比", value: "预测区间" },
            "退化曲线",
            "误差热图",
            { label: "指标对比", value: "指标对比", disabled: !evaluated },
          ]}
        />
        <span className="spacer" />
        <ExportPredictions intersection={intersection} base={run} runs={runs} rows={rows} />
      </div>
      <div className="run-row report-controls">
        {models.map(({ run: item, color, glyph, label }) => {
          const shown = visible.some((m) => m.run.id === item.id)
          return models.length === 1 ? (
            <span key={item.id} style={{ color }}>
              {glyph} {label}
            </span>
          ) : (
            <button
              key={item.id}
              type="button"
              className="prediction-legend"
              title={item.name}
              aria-label={`显示 ${label} 预测`}
              style={{ color }}
              aria-pressed={shown}
              onClick={() => {
                if (shown && visible.length <= 1) return void message.info("至少保留一组预测。")
                setHidden((ids) => (shown ? [...ids, item.id] : ids.filter((id) => id !== item.id)))
              }}
            >
              {glyph} {label}
            </button>
          )
        })}
        {chart !== "指标对比" && (
          <>
            <span className="spacer" />
            <Segmented
              size="small"
              aria-label="逐电池范围"
              value={scope}
              onChange={(value) => {
                setSelected("")
                setScope(value)
              }}
              options={[
                "全部记录",
                ...(threshold == null
                  ? []
                  : [{ label: `误差 > ${threshold}%`, value: "超出阈值", disabled: !evaluated }]),
                { label: "缺少真值", value: "缺少真值", disabled: !missing },
              ]}
            />
            {limits.length > 1 && evaluated > 0 && (
              <Segmented<number>
                size="small"
                aria-label="相对误差阈值"
                options={limits.map((value) => ({ value, label: `±${Number((value * 100).toPrecision(10))}%` }))}
                value={limit}
                onChange={setLimitChoice}
              />
            )}
            {!!clients.length && (
              <Select
                size="small"
                aria-label="按客户端筛选预测"
                value={client}
                style={{ width: 170 }}
                options={[{ label: "全部客户端", value: 0 }, ...clients]}
                onChange={(value) => {
                  setClient(value)
                  setSelected("")
                  setText("")
                }}
              />
            )}
            <Input
              aria-label="筛选预测电芯"
              placeholder="分组或文件名"
              prefix={<Search size={14} />}
              allowClear
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                setSelected("")
              }}
              style={{ width: 175 }}
            />
          </>
        )}
      </div>
      {chart === "指标对比" ? (
        <ComparisonScores models={visible} />
      ) : !rows.length ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前范围没有预测记录" />
      ) : chart === "退化曲线" ? (
        <AsyncView label="退化曲线">
          <Lifetimes models={visible} dark={dark} rows={rows} onInspect={inspect} selected={selected} onPick={pick} />
        </AsyncView>
      ) : chart === "预测区间" ? (
        <Intervals models={visible} rows={rows} selected={selected} onPick={pick} />
      ) : chart === "误差热图" ? (
        <Errors threshold={threshold} models={visible} rows={rows} selected={selected} onPick={pick} />
      ) : (
        <div className={runs.length > 2 ? "result-summary multiple" : "result-summary"}>
          <Measures runs={runs} />
          <div>
            <div className="run-row context">
              <span>预测 EOL（圈）</span>
              {!ordinal && <span>虚线为理想预测{threshold != null && `，灰色区间为 ±${threshold}%`}</span>}
              {evaluated > 0 && missing > 0 && (
                <Segmented
                  size="small"
                  aria-label="预测图范围"
                  options={["全部预测", "对照真值"]}
                  value={ordinal ? "全部预测" : "对照真值"}
                  onChange={(value) => setShowAll(value === "全部预测")}
                />
              )}
            </div>
            {plotted[0]?.points.length ? (
              <AsyncView label="预测散点图">
                <Scatter
                  dark={dark}
                  series={plotted}
                  diagonal={!ordinal}
                  tolerance={limit}
                  ordinal={ordinal}
                  axis={ordinal ? "电芯序号（按当前顺序）" : "实际 EOL（圈）"}
                  className="prediction-chart"
                  label={ordinal ? "预测 EOL" : "预测与实际 EOL 对比"}
                  onPick={pick}
                />
              </AsyncView>
            ) : (
              <p className="context">当前范围缺少真值。请选择全部预测。</p>
            )}
          </div>
        </div>
      )}
      <div className="run-row report-heading">
        <h2>
          逐电芯预测 · {rows.length !== run.estimates.length && `${count(rows.length)} / `}
          {count(run.estimates.length)} 块
        </h2>
        <span className="context">{predictionLabel(run.config)}</span>
        {(needle || scope !== "全部记录") && (
          <button
            className="link"
            type="button"
            onClick={() => {
              setText("")
              setSelected("")
              setScope("全部记录")
            }}
          >
            显示全部
          </button>
        )}
      </div>
      <Table<Estimate>
        size="small"
        showSorterTooltip={false}
        rowKey="id"
        dataSource={rows}
        columns={columns}
        rowClassName={(r) => (r.digest === selected ? "picked-estimate" : "")}
        scroll={{
          x: predictions.length ? 800 + (evaluated ? 490 : 355) * predictions.length : hasIntervals ? 1010 : 795,
        }}
        pagination={{ pageSize: 12, hideOnSinglePage: true, showSizeChanger: false }}
      />
      <p className="fine-print">
        {hasCycleNumber && "截止循环号沿用原始编号。"}
        {hasIntervals &&
          runs.some((r) => !isEvaluation(r.config) && (r.config.mc_samples ?? 0) > 0) &&
          "区间取 MC Dropout 输出的第 5 和 95 百分位，未经覆盖率校准。"}
        {evaluated > 0 && evaluated < 10 && "有真值的电芯不足 10 块，指标仅供这组样本参考。"}
      </p>
    </>
  )
}
