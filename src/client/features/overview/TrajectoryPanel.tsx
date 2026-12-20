import { useQueryClient } from "@tanstack/react-query"
import { App, Button, Empty, InputNumber, Segmented, Select, Spin, Table } from "antd"
import { ArrowRight, Trash2, X } from "lucide-react"
import { useMemo, useState } from "react"
import { compareLimit } from "../../../contracts/http/observations"
import { LinePlot } from "../../charts/curves/LinePlot"
import { count, decimal } from "../../ui/format"
import { sohThreshold } from "../data/soh"
import { CellAudit } from "./CellAudit"
import type { CompareActions } from "./CellCatalog"
import { type Axis, axes, beyondLabel, cellName, type Row } from "./classification"
import { trajectoriesQuery } from "./queries"
import { closestRecord, colors, type Scale, type Style, traces } from "./trajectory"
import { useTrajectories } from "./useTrajectories"

interface Props extends CompareActions {
  rows: Row[]
  dark: boolean
  summary?: boolean
  onClear: () => void
  onBrowse: () => void
}

const groupAxes: Axis[] = ["group", "material", "form", "capacity", "chargeRate", "dischargeRate", "soc"]
export default function TrajectoryPanel({
  rows,
  dark,
  summary,
  compare,
  onToggle,
  onPreview,
  onSee,
  onClear,
  onBrowse,
}: Props) {
  const cache = useQueryClient()
  const { message } = App.useApp()
  const [axis, setAxis] = useState<Axis>("group")
  const [scale, setScale] = useState<Scale>("soh")
  const [style, setStyle] = useState<Style>("line")
  const [limit, setLimit] = useState<number | null>(null)
  const [engine, setEngine] = useState("")
  const [active, setActive] = useState<string>()
  const show = useMemo(
    () => (summary ? rows.filter(({ cell }) => cell.validPoints > 0 && cell.firstAh !== null) : rows),
    [rows, summary],
  )
  const byDigest = useMemo(() => new Map(show.map((row) => [row.digest, row])), [show])
  const selected = active ? byDigest.get(active) : undefined
  const { labels, byCell } = useMemo(() => colors(show, axis, dark), [show, axis, dark])
  const highResolution = !summary && show.reduce((n, r) => n + r.cell.review.profile.quality.cycles, 0) <= 1_000_000
  const query = useTrajectories(show, highResolution)
  const drawing = highResolution || style !== "smooth" ? style : "line"
  const {
    lines: series,
    min,
    max,
  } = useMemo(
    () => traces(show, query.data ?? [], byCell, scale, drawing, limit),
    [show, query.data, byCell, scale, drawing, limit],
  )
  const lines = useMemo(() => {
    if (!selected || !series.some((line) => line.id === selected.digest)) return series
    return series
      .map((line) => ({ ...line, highlighted: selected.digest === line.id, faint: selected.digest !== line.id }))
      .sort((a, b) => Number(a.highlighted) - Number(b.highlighted))
  }, [series, selected])
  const [position, setPosition] = useState<number>()
  const pick = (cycle: number, digest: string) => {
    setActive(digest)
    setPosition(cycle)
  }
  const preview = async (row: Row, cycle?: number) => {
    if (cycle === undefined) return onPreview(row.cell)
    try {
      const source = highResolution ? query.data : await cache.fetchQuery(trajectoriesQuery([row.digest], true))
      const curve = source?.find((c) => c.digest === row.digest)
      if (!curve) throw new Error("已找不到该电池，请刷新分析索引。")
      onPreview(row.cell, closestRecord(curve, cycle))
    } catch (error) {
      message.error(error instanceof Error ? error.message : "无法读取循环记录。")
    }
  }
  if (!show.length)
    return summary ? (
      <Empty description="索引中没有有效的放电容量记录" />
    ) : (
      <Empty description="还没有对比电池。可以从电池清单跨来源加入，最多 200 块。">
        <Button type="primary" onClick={onBrowse}>
          选择对比电池
        </Button>
      </Empty>
    )
  return (
    <section className="overview-panel trajectory-panel">
      <div className="section-heading">
        <h2>
          {summary ? "容量退化轨迹" : "多曲线对比"} · {count(show.length)} 块
        </h2>
        <div className="analysis-actions">
          <Select<Axis>
            aria-label="轨迹着色"
            value={axis}
            onChange={setAxis}
            options={groupAxes.map((value) => ({ value, label: `按${axes[value]}着色` }))}
          />
          <Segmented<Scale>
            value={scale}
            options={[
              { value: "soh", label: "SOH %" },
              { value: "relative", label: "相对初值 %" },
              { value: "ah", label: "放电容量 Ah" },
            ]}
            onChange={setScale}
          />
          <Segmented<Style>
            value={drawing}
            options={[
              { value: "line", label: "折线" },
              { value: "scatter", label: "散点" },
              ...(highResolution ? [{ value: "smooth" as const, label: "5 点平滑" }] : []),
            ]}
            onChange={setStyle}
          />
          <InputNumber
            aria-label="循环号上限"
            min={1}
            max={1e7}
            precision={0}
            placeholder="全部循环"
            value={limit}
            onChange={(v) => setLimit(v)}
          />
          {limit != null && (
            <Button type="text" onClick={() => setLimit(null)}>
              全部
            </Button>
          )}
        </div>
      </div>
      <p className="context">
        {highResolution ? "逐圈容量" : "逐块保留容量峰谷"}
        {summary && show.length < rows.length && ` · ${count(rows.length - show.length)} 块缺少有效容量记录`}
        {!summary && !highResolution && " · 超过 100 万条记录，缩小选择可显示逐圈数据"}
        {scale === "soh" && " · 标称容量为 100%，缺失时用首个正放电容量"}
        {scale === "relative" && " · 首个正放电容量为 100%"}
        {drawing === "line" && " · 虚线表示 EOL 缺失或冲突"}
        {drawing === "scatter" && engine && ` · ${engine}`}
      </p>
      {(!summary || query.stop || query.stopped || query.failures.length > 0) && (
        <div className="analysis-actions trace-tools">
          {!summary && (
            <Select
              aria-label="突出显示曲线"
              placeholder="查找并突出曲线"
              showSearch={{ optionFilterProp: "label" }}
              allowClear
              style={{ width: 248 }}
              value={selected?.digest}
              options={show.map(({ digest, cell }) => ({ value: digest, label: `${cell.group} / ${cellName(cell)}` }))}
              onChange={(digest) => {
                setActive(digest)
                setPosition(undefined)
              }}
            />
          )}
          {query.stop && (
            <>
              <span role="status">
                读取 {count(query.read)} / {count(show.length)}
              </span>
              <Button onClick={query.stop}>停止读取</Button>
            </>
          )}
          {query.stopped && <span role="status">已停止 · 已保留 {query.data?.length ?? 0} 条</span>}
          {!query.stop && (query.stopped || query.failures.length > 0) && (
            <Button onClick={() => void query.refetch()}>继续读取</Button>
          )}
          {!summary && (
            <>
              <span className="spacer" />
              <Button icon={<Trash2 size={14} />} type="text" onClick={onClear}>
                清空对比
              </Button>
              <Button onClick={onBrowse}>继续选择</Button>
            </>
          )}
        </div>
      )}
      {query.failures.length > 0 && (
        <details className="caution">
          <summary>{query.failures.length} 块电池的容量读取失败</summary>
          {query.failures.map(({ digest, reason }) => (
            <div key={digest}>
              {byDigest.get(digest)?.cell.name} · {reason}
            </div>
          ))}
        </details>
      )}
      {query.isLoading ? (
        <div className="analysis-loading">
          <Spin size="small" /> 正在读取容量轨迹…
        </div>
      ) : !lines.length ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={query.stopped ? "尚未返回曲线，可继续读取。" : "当前范围没有可绘制的容量记录。"}
        />
      ) : (
        <>
          <LinePlot
            active
            overview={summary && lines.length > compareLimit}
            dark={dark}
            lines={lines}
            axis="原始循环号"
            min={min}
            max={max}
            reference={scale === "ah" ? undefined : sohThreshold}
            onEngine={setEngine}
            cursor={selected ? position : undefined}
            onPick={pick}
          />
          <div className="trace-key">
            {labels.map((item) => (
              <span key={item.key}>
                <i style={{ background: item.color }} />
                {item.key} · {item.n}
              </span>
            ))}
          </div>
          {(query.data?.length ?? 0) > lines.length && (
            <p className="caution">
              {count((query.data?.length ?? 0) - lines.length)} 块电池在当前范围内缺少有效记录。
            </p>
          )}
          <div className="section-heading">
            {selected ? (
              <div className="analysis-actions">
                <b>{cellName(selected.cell)}</b>
                <span>
                  {selected.cell.group} · {selected.values.material} · EOL{" "}
                  {selected.cell.conflicting ? "冲突" : (selected.cell.cycles ?? "—")}
                </span>
                <Button size="small" onClick={() => void preview(selected, position)}>
                  {position === undefined ? "电池详情" : "查看对应记录"}
                </Button>
                <Button
                  size="small"
                  type="text"
                  onClick={() => {
                    setActive(undefined)
                    setPosition(undefined)
                  }}
                >
                  取消突出
                </Button>
                <Button size="small" onClick={() => onToggle(selected.cell)}>
                  {!summary || compare.some((c) => c.review.digest === selected.digest) ? "移出对比" : "加入对比"}
                </Button>
              </div>
            ) : (
              <span className="context">点击曲线选择电池 · 同组颜色越深，EOL 越大</span>
            )}
            {summary && (
              <Button size="small" onClick={onSee} iconPlacement="end" icon={<ArrowRight size={14} />}>
                多曲线对比
              </Button>
            )}
          </div>
        </>
      )}
      {!summary && (
        <>
          <h3>所选电池的记录范围与工况</h3>
          <p className="context">展开查看协议、SOC 和前 100 条记录。</p>
          <Table
            size="small"
            dataSource={rows}
            rowKey="digest"
            expandable={{ expandedRowRender: (r) => <CellAudit row={r} onPreview={onPreview} /> }}
            scroll={{ x: 1390 }}
            pagination={rows.length > 12 ? { defaultPageSize: 12 } : false}
            columns={[
              { title: "数据来源", dataIndex: ["cell", "group"], ellipsis: true, width: 120 },
              {
                title: "电池编号",
                ellipsis: true,
                width: 204,
                render: (_, row) => (
                  <button className="link cell-name" type="button" onClick={() => onPreview(row.cell)}>
                    <i style={{ background: byCell.get(row.digest) }} />
                    {cellName(row.cell)}
                  </button>
                ),
              },
              {
                title: "首圈 → 最大编号",
                render: (_, { cell: c }) => `${c.audit?.window.first ?? "—"} → ${c.maxCycle ?? "—"}`,
              },
              { title: "有效容量点", width: 100, align: "right", render: (_, { cell }) => count(cell.validPoints) },
              { title: "首个有效 Ah", width: 108, align: "right", render: (_, { cell }) => decimal(cell.firstAh) },
              {
                title: "标称 Ah",
                width: 90,
                align: "right",
                render: (_, { cell }) => decimal(cell.review.profile.metadata.nominalAh),
              },
              { title: "材料 / 形态", render: (_, { values: v }) => `${v.material} / ${v.form}` },
              {
                title: "EOL",
                render: (_, { cell: c, checks }) => (
                  <span className={checks.flags.length ? "caution" : ""} title={checks.flags.join("、")}>
                    {c.conflicting ? "冲突" : (c.cycles ?? "无标签")}
                    {checks.flags.includes(beyondLabel) && " · 超出"}
                  </span>
                ),
              },
              { title: "充 / 放电倍率", render: (_, { values: v }) => `${v.chargeRate} / ${v.dischargeRate}` },
              {
                title: "实测温度 °C",
                render: (
                  _,
                  {
                    cell: {
                      review: {
                        profile: { quality: q },
                      },
                    },
                  },
                ) => (q.temperatureCycles ? `${decimal(q.temperatureMin)} – ${decimal(q.temperatureMax)}` : "—"),
              },
              {
                title: "",
                width: 116,
                fixed: "end",
                render: (_, { cell, digest }) => (
                  <>
                    <Button
                      type={digest === active ? "primary" : "link"}
                      size="small"
                      onClick={() => {
                        setActive(digest === active ? undefined : digest)
                        setPosition(undefined)
                      }}
                    >
                      {digest === active ? "取消" : "突出"}
                    </Button>
                    <Button
                      type="text"
                      icon={<X size={15} />}
                      aria-label={`移除 ${cellName(cell)}`}
                      onClick={() => onToggle(cell)}
                    />
                  </>
                ),
              },
            ]}
          />
        </>
      )}
    </section>
  )
}
