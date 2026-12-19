import { Alert, App, Checkbox, Empty, Input, Segmented, Table, type TableProps } from "antd"
import { Search } from "lucide-react"
import { useMemo, useState } from "react"
import type { IndexedFile } from "../../../contracts/http/data"
import { isEvaluation } from "../../../contracts/http/experiments"
import type { Estimate, RunDetail, RunReport } from "../../../contracts/http/runs"
import { request } from "../../api/http"
import { ComparisonScores } from "./ComparisonScores"
import { Errors } from "./Errors"
import { Intervals } from "./Intervals"
import { modelSeries } from "./predictionPlots"
import "./results.css"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { count, decimal, signed } from "../../ui/format"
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

function meanChange(value: number | null) {
  if (value === null) return ""
  if (value === 0) return " · MAE 相同"
  const magnitude = Math.abs(value)
  const amount = magnitude < 0.005 ? magnitude.toExponential(2) : decimal(magnitude)
  return ` · MAE ${value > 0 ? "降低" : "增加"} ${amount} 圈`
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
  const original = new Map([run, ...peers].map((r) => [r.id, r.estimates.length]))
  return (
    <>
      {comparison.some((item) => item.compatible && item.excluded.length > 0) && (
        <div className="run-row">
          <Checkbox checked={intersection} disabled={!subset.length} onChange={(e) => setPartial(e.target.checked)}>
            仅比较共同电池
          </Checkbox>
          <span className="context">
            {subset[0]
              ? `各运行共有 ${count(subset[0].estimates.length)} 块文件内容和真实标签一致的电池`
              : "所有运行之间没有标签一致的共同电池"}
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
            title={`R${c.report.number} 未纳入直接对照 · 内容与标签一致 ${count(c.common)} 块。${c.excluded.join("，")}。`}
          />
        ))}
      {runs.length > 1 && (
        <p className="fine-print">
          {intersection
            ? `仅使用 ${count(base.estimates.length)} 块共同电池重新计算指标。排除非共同、缺失或标签不一致的记录 · ${runs.map((r) => `R${r.number} ${count((original.get(r.id) ?? r.estimates.length) - r.estimates.length)} 条`).join("，")}。`
            : `已按内容和标签对齐 ${count(run.estimates.length)} 块评估电芯。`}
          均观察前 {run.config.early_cycles} 条循环记录。
          {comparison
            .filter((c) => (intersection ? c.compatible : !c.excluded.length) && c.differences.length)
            .map((c) => `R${c.report.number} 的${c.differences.join("、")}不同。`)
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
  const [text, setText] = useState("")
  const [selected, setSelected] = useState("")
  const [loading, setLoading] = useState("")
  const [scope, setScope] = useState("全部记录")
  const [chart, setChart] = useState("预测散点")
  const models = useMemo(() => modelSeries(runs, dark), [runs, dark])
  const [hidden, setHidden] = useState<string[]>([])
  const visible = useMemo(() => {
    const items = models.filter((m) => !hidden.includes(m.run.id))
    return items.length ? items : models
  }, [models, hidden])
  const evaluated = run.metrics ? (run.metrics.evaluated ?? run.estimates.length) : 0
  const missing = run.estimates.length - evaluated
  const [showAll, setShowAll] = useState(true)
  const ordinal = !evaluated || (missing > 0 && showAll)
  const predictions = useMemo(() => runs.slice(1).map((peer) => pairPredictions(run, peer)), [run, runs])
  const needle = text.trim().toLowerCase()
  const rows = useMemo(
    () =>
      run.estimates.filter((p) => {
        if (needle && !`${p.group}/${p.name}`.toLowerCase().includes(needle)) return false
        return (
          scope === "全部记录" ||
          (scope === "缺少真值" && p.actual == null) ||
          (scope === "误差 > 15%" && models.some((m) => (relativeError(m.values.get(p.digest)) ?? 0) > 15))
        )
      }),
    [run.estimates, models, scope, needle],
  )
  const plotted = useMemo(
    () =>
      visible.map((m) => ({
        styleIndex: models.indexOf(m),
        name: `R${m.run.number} · ${m.run.config.model}`,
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
  const inspect = async (row: Estimate, record = run.config.early_cycles - 1) => {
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
          title={`查看 ${name} 第 ${run.config.early_cycles} 条循环记录的信号`}
          className="link truncate"
          onClick={() => void inspect(item)}
        >
          {item.client && `C${item.client} · `}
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
      render: (v) => v ?? "—",
    },
    { title: `R${run.number} 预测`, width: 106, dataIndex: "estimate", align: "right", render: decimal },
    {
      title: predictions.length ? `R${run.number} 绝对误差` : "绝对误差",
      width: predictions.length ? 120 : 102,
      align: "right",
      sorter: (a, b) => (absoluteError(a) ?? -1) - (absoluteError(b) ?? -1),
      render: (_, row) => decimal(absoluteError(row)),
    },
  ]
  function relativeColumn(model?: (typeof models)[number]) {
    if (!model) return
    const error = (row: Estimate) => relativeError(model.values.get(row.digest))
    columns.push({
      title: `${models.length > 1 ? `R${model.run.number} ` : ""}相对误差`,
      align: "right",
      width: 129,
      sorter: (a, b) => (error(a) ?? -1) - (error(b) ?? -1),
      render: (_, row) => {
        const value = error(row)
        return value == null ? "—" : <span className={value > 15 ? "caution" : ""}>{decimal(value)}%</span>
      },
    })
  }
  relativeColumn(models[0])
  for (const [i, match] of predictions.entries()) {
    const reduction = (row: Estimate) => errorReduction(row, match.estimates.get(row.digest))
    columns.push(
      {
        title: `R${match.number} 预测`,
        width: 106,
        align: "right",
        render: (_, row) => decimal(match.estimates.get(row.digest)?.estimate),
      },
      {
        title: `R${match.number} 绝对误差`,
        width: 120,
        align: "right",
        render: (_, row) => decimal(absoluteError(match.estimates.get(row.digest))),
      },
    )
    relativeColumn(models[i + 1])
    if (evaluated)
      columns.push({
        title: `R${match.number} 误差减少`,
        width: 135,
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
  if (!predictions.length && !isEvaluation(run.config) && run.config.mc_samples)
    columns.push(
      {
        title: "90% 分位区间",
        width: 182,
        align: "right",
        render: (_, row) => (
          <span
            className={
              row.lower !== null &&
              row.upper !== null &&
              row.actual !== null &&
              (row.actual < row.lower || row.actual > row.upper)
                ? "caution"
                : ""
            }
          >
            {decimal(row.lower)} – {decimal(row.upper)}
          </span>
        ),
      },
      {
        title: "覆盖",
        width: 68,
        align: "center",
        render: (_, row) =>
          row.actual === null
            ? "—"
            : row.lower !== null && row.upper !== null && row.actual >= row.lower && row.actual <= row.upper
              ? "是"
              : "否",
      },
    )
  return (
    <>
      {!!evaluated && predictions.length > 0 && (
        <div className="paired-errors">
          <span className="context">
            以 R{run.number} 为基准，按 {count(evaluated)} 块有真值电芯的绝对误差比较。正值表示误差减小。
          </span>
          {predictions.map(({ number, better, worse, tied, meanReduction }) => (
            <span key={number}>
              <strong>R{number}</strong>
              {predictions.length === 1 && meanChange(meanReduction)} · 减小 {count(better)} · 增大 {count(worse)} ·
              相同 {count(tied)}
            </span>
          ))}
        </div>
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
            "预测区间",
            "退化曲线",
            "误差热图",
            { label: "指标对比", value: "指标对比", disabled: !evaluated },
          ]}
        />
        <span className="spacer" />
        <ExportPredictions intersection={intersection} base={run} runs={runs} rows={rows} />
      </div>
      <div className="run-row report-controls">
        {models.map(({ run: item, color, glyph }) => {
          const shown = visible.some((m) => m.run.id === item.id)
          return models.length === 1 ? (
            <span key={item.id} style={{ color }}>
              {glyph} R{item.number}
            </span>
          ) : (
            <button
              key={item.id}
              type="button"
              className="prediction-legend"
              title={item.name}
              aria-label={`显示 R${item.number} 预测`}
              style={{ color }}
              aria-pressed={shown}
              onClick={() => {
                if (shown && visible.length <= 1) return void message.info("至少保留一组预测。")
                setHidden((ids) => (shown ? [...ids, item.id] : ids.filter((id) => id !== item.id)))
              }}
            >
              {glyph} R{item.number}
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
                { label: "误差 > 15%", value: "误差 > 15%", disabled: !evaluated },
                { label: "缺少真值", value: "缺少真值", disabled: !missing },
              ]}
            />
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
        <Errors models={visible} rows={rows} selected={selected} onPick={pick} />
      ) : (
        <div className={runs.length > 2 ? "result-summary multiple" : "result-summary"}>
          <Measures runs={runs} />
          <div>
            <div className="run-row context">
              <span>预测 EOL（圈）</span>
              {!ordinal && <span>虚线为理想预测，灰色区间为 ±15%</span>}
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
                  ordinal={ordinal}
                  axis={ordinal ? "电芯序号（按当前顺序）" : "实际 EOL（圈）"}
                  className="prediction-chart"
                  label={ordinal ? "全部电芯的寿命预测值" : "电芯寿命预测值与实际值对比"}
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
        <span className="context">点击文件名查看第 {run.config.early_cycles} 条记录</span>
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
          x: predictions.length
            ? 800 + (evaluated ? 490 : 355) * predictions.length
            : !isEvaluation(run.config) && run.config.mc_samples
              ? 1010
              : 795,
        }}
        pagination={{ pageSize: 12, hideOnSinglePage: true, showSizeChanger: false }}
      />
      <p className="fine-print">
        截止循环号沿用原始编号，误差单位为圈。
        {run.config.model === "ONNX"
          ? "当前结果为登记模型的 CPU 点预测。"
          : isEvaluation(run.config)
            ? "当前结果由选定的训练权重直接预测。"
            : run.trial?.method === "direct"
              ? "源模型直接预测使用选定的源权重。"
              : run.bestEpoch
                ? "点预测来自验证集 MAE 最低的权重。"
                : "未设置验证组，点预测使用末轮权重。"}
        {runs.some((r) => !isEvaluation(r.config) && (r.config.mc_samples ?? 0) > 0) &&
          "区间取 MC Dropout 输出的第 5 和 95 百分位，未经覆盖率校准。"}
        {evaluated > 0 && evaluated < 10 && "有真值的电芯不足 10 块，指标仅供这组样本参考。"}
      </p>
    </>
  )
}
