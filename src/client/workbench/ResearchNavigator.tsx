import { useQuery } from "@tanstack/react-query"
import { Button, Input, Spin } from "antd"
import {
  Archive,
  ArrowRightLeft,
  Blocks,
  Box,
  Boxes,
  ChartScatter,
  CheckCircle2,
  CircleAlert,
  CircleDashed,
  FileCode2,
  FlaskConical,
  Layers3,
  type LucideIcon,
  Network,
  RefreshCw,
  ScanSearch,
  Search,
  Trash2,
} from "lucide-react"
import { useDeferredValue, useEffect, useRef, useState } from "react"
import { type Experiment, isEvaluation } from "../../contracts/http/experiments"
import { active } from "../../contracts/http/runs"
import { sourceLabel } from "../../contracts/http/transfer"
import { componentId, registryQuery } from "../features/components/queries"
import { datasetsQuery } from "../features/datasets/queries"
import { type ExperimentGroup, experimentGroups, experimentsQuery, inGroup } from "../features/experiments/queries"
import { modelStates, modelsQuery, weightKey, weightsQuery } from "../features/models/queries"
import { queueQuery, runTitle, stateNames } from "../features/runs/queries"
import { studiesQuery, status as studyStatus } from "../features/studies/queries"
import { count, dateTime } from "../ui/format"
import { runScore } from "../ui/metrics"
import "./research.css"

interface Item {
  id: string
  label: string
  fullName?: string
  detail: string
  section: string
  standalone?: boolean
  icon: LucideIcon
  tone?: string
  open: () => void
}

interface Props {
  title: string
  selected: string
  items: Item[]
  total?: number
  loading: boolean
  error: Error | null
  refresh: () => void
}

function Navigator({ title, selected, items, total = items.length, loading, error, refresh }: Props) {
  const [filter, setFilter] = useState("")
  const query = useDeferredValue(filter).trim().toLowerCase()
  const selectedButton = useRef<HTMLButtonElement>(null)
  const present = items.some((item) => item.id === selected)
  useEffect(() => {
    if (present && !query && selected) selectedButton.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [query, selected, present])
  const groups = new Map<string, Item[]>()
  let found = 0
  for (const item of items) {
    if (query && !`${item.label} ${item.detail} ${item.section} ${item.fullName ?? ""}`.toLowerCase().includes(query))
      continue
    const list = groups.get(item.section)
    if (list) list.push(item)
    else groups.set(item.section, [item])
    found++
  }
  return (
    <aside className="resources research" aria-label={title}>
      <header>
        <h2>{title}</h2>
        <Button
          type="text"
          size="small"
          icon={<RefreshCw size={14} />}
          loading={loading}
          onClick={refresh}
          title="刷新列表"
          aria-label={`刷新${title}`}
        />
      </header>
      <div className="resource-filter">
        <Input
          size="small"
          placeholder={total > items.length ? `筛选最近 ${items.length} 项` : `筛选${title}`}
          aria-label={`筛选${title}`}
          prefix={<Search size={13} />}
          value={filter}
          allowClear
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <div className="tree-scroll">
        {error && <p className="negative">{error.message}</p>}
        {!found && !error && (
          <div className="empty-tree">{loading ? <Spin size="small" /> : query ? "没有匹配项" : `暂无${title}`}</div>
        )}
        {Array.from(groups, ([section, rows]) => {
          const buttons = rows.map(({ id, label, fullName, detail, icon: Icon, tone, open }) => (
            <button
              key={id}
              ref={id === selected ? selectedButton : undefined}
              className="research-item"
              type="button"
              title={[label, fullName, detail].filter(Boolean).join("\n")}
              aria-current={id === selected}
              onClick={open}
            >
              <Icon size={15} className={tone} />
              <span className="truncate">{label}</span>
              <small className="truncate">{detail}</small>
            </button>
          ))
          if (rows[0]?.standalone) return buttons
          return (
            <details key={section} open>
              <summary>
                {section} <span>{count(rows.length)}</span>
              </summary>
              <div className="tree-branch">{buttons}</div>
            </details>
          )
        })}
      </div>
      <footer className="context">
        <span>共 {count(total)} 项</span>
        {query ? <span>匹配 {count(found)} 项</span> : total > items.length && <span>其余见历史记录</span>}
      </footer>
    </aside>
  )
}

type Picker<T = string> = { id: string; onOpen: (value: T) => void }
export function StudyNavigator({ id, onOpen }: Picker) {
  const { data = [], error, isFetching, refetch } = useQuery(studiesQuery)
  return (
    <Navigator
      title="域分析记录"
      selected={id}
      error={error}
      loading={isFetching}
      refresh={() => void refetch()}
      items={data.map((job) => ({
        id: job.id,
        label: job.name,
        section: job.spec.space === "physical" ? "物理特征" : "模型特征",
        icon: ChartScatter,
        detail: `${studyStatus[job.state]} · ${dateTime(job.createdAt)}`,
        tone: job.state === "failed" ? "negative" : !job.finishedAt ? "link" : undefined,
        open: () => onOpen(job.id),
      }))}
    />
  )
}
export function ComponentNavigator({ id, onOpen }: Picker) {
  const { data = [], error, isFetching, refetch } = useQuery(registryQuery)
  const selected =
    data.find((item) => componentId(item) === id) ??
    data.find((c) => c.scope === "model" && c.state === "enabled") ??
    data[0]
  return (
    <Navigator
      title="组件库"
      selected={selected ? componentId(selected) : ""}
      error={error}
      loading={isFetching}
      refresh={() => void refetch()}
      items={data
        .map((c) => ({
          id: componentId(c),
          label: c.type,
          fullName: `${c.filename} ${c.scope} ${c.summary}`,
          section: c.state === "deleted" ? "已删除" : c.scope,
          icon: c.state === "deleted" ? Trash2 : c.origin === "uploaded" ? FileCode2 : Blocks,
          tone: c.state === "enabled" ? undefined : "context",
          detail:
            c.state === "deleted"
              ? "可恢复"
              : c.state === "disabled"
                ? "已停用"
                : c.origin === "uploaded"
                  ? "上传"
                  : "内置",
          open: () => onOpen(componentId(c)),
        }))
        .sort((a, b) => Number(a.section === "已删除") - Number(b.section === "已删除"))}
    />
  )
}
export function DatasetNavigator({ id, onOpen }: Picker) {
  const { data = [], error, isFetching, refetch } = useQuery(datasetsQuery)
  const versions = new Map<string, number>()
  for (const v of data) versions.set(v.datasetId, (versions.get(v.datasetId) ?? 0) + 1)
  return (
    <Navigator
      title="数据集"
      selected={data.find((version) => version.id === id)?.id ?? data[0]?.id ?? ""}
      error={error}
      loading={isFetching}
      refresh={() => void refetch()}
      items={data.map((v) => {
        const standalone = versions.get(v.datasetId) === 1
        return {
          id: v.id,
          label: standalone ? v.name : `数据版本 ${v.version}`,
          fullName: `${v.name} · 数据版本 ${v.version} · ${v.sourceName} · ${dateTime(v.createdAt)}`,
          detail: `${count(v.contents)} 块电芯 · ${count(v.splits)} 个划分`,
          section: v.name,
          standalone,
          icon: Layers3,
          open: () => onOpen(v.id),
        }
      })}
    />
  )
}

const kindIcons = {
  all: Boxes,
  train: FlaskConical,
  evaluate: ScanSearch,
  transfer: ArrowRightLeft,
  archived: Archive,
}
export function ExperimentNavigator({ id, onOpen }: Picker<ExperimentGroup>) {
  const { data = [], error, isLoading } = useQuery(experimentsQuery)
  function category(group: ExperimentGroup) {
    const Icon = kindIcons[group]
    return (
      <button
        type="button"
        key={group}
        className="research-group"
        aria-current={id === group}
        onClick={() => onOpen(group)}
      >
        <Icon size={15} />
        {experimentGroups[group]}
        <span>{count(data.filter((e) => inGroup(e, group)).length)}</span>
      </button>
    )
  }
  return (
    <aside className="resources research" aria-label="实验分类">
      <header>
        <h2>实验</h2>
        {isLoading && <Spin size="small" />}
      </header>
      <div className="tree-scroll">
        {error && <p className="negative">{error.message}</p>}
        {category("all")}
        <div className="tree-branch experiment-kinds">
          {(Object.keys(experimentGroups) as ExperimentGroup[])
            .filter((key) => key !== "all" && key !== "archived")
            .map(category)}
        </div>
        {category("archived")}
      </div>
    </aside>
  )
}

export function FederationNavigator({ id, onOpen }: { id: string; onOpen: (item: Experiment) => void }) {
  const { data = [], error, isFetching, refetch } = useQuery(experimentsQuery)
  return (
    <Navigator
      title="联邦模拟"
      selected={id}
      error={error}
      loading={isFetching}
      refresh={() => void refetch()}
      items={data
        .filter((e) => e.kind === "federated")
        .map((e) => ({
          id: e.id,
          label: e.name,
          detail: `${e.model} · ${e.state ? stateNames[e.state] : "未运行"} · 修订 ${e.revision}`,
          section: e.archived ? "已归档" : e.running ? "正在运行" : "模拟方案",
          icon: Network,
          open: () => onOpen(e),
        }))}
    />
  )
}

export function RunNavigator({ id, onOpen }: Picker) {
  const { data, error, isFetching, refetch } = useQuery(queueQuery())
  const rows = data?.runs ?? []
  return (
    <Navigator
      title="运行记录"
      selected={id || rows[0]?.id || ""}
      error={error}
      loading={isFetching && !data}
      refresh={() => void refetch()}
      total={data?.total}
      items={rows.map((r) => ({
        id: r.id,
        label: runTitle(r, true),
        fullName: r.trial ? `${r.config.model} · ${r.name}` : undefined,
        icon: active(r.state) ? CircleDashed : r.state === "succeeded" ? CheckCircle2 : CircleAlert,
        tone: active(r.state)
          ? "link"
          : r.state === "succeeded"
            ? "positive"
            : r.state === "failed"
              ? "negative"
              : "context",
        section: active(r.state) ? "当前任务" : "最近结束",
        detail: `${r.trial && r.trial.method !== "direct" && !isEvaluation(r.config) ? `种子 ${r.trial.seed ?? r.config.seed}` : r.config.model} · ${stateNames[r.state]} · ${runScore(r) ?? dateTime(r.createdAt).slice(-8)}`,
        open: () => onOpen(r.id),
      }))}
    />
  )
}

export function ModelNavigator({ id, onOpen }: Picker) {
  const { data = [], error, isFetching, refetch } = useQuery(modelsQuery)
  const weights = useQuery(weightsQuery)
  if (id.startsWith(weightKey("")) || (!id && !data.length && weights.data?.length)) {
    return (
      <Navigator
        title="训练权重"
        selected={id === weightKey("") || !id ? weightKey(weights.data?.[0]?.id ?? "") : id}
        error={weights.error}
        loading={weights.isLoading}
        refresh={() => void weights.refetch()}
        items={(weights.data ?? []).map((w) => ({
          id: weightKey(w.id),
          label: `${sourceLabel(w)} · ${w.name}`,
          icon: Box,
          section: w.config.model,
          detail: `${w.weights.length} 份权重 · ${w.config.early_cycles} 圈 × ${w.config.points_per_cycle} 点`,
          open: () => onOpen(weightKey(w.id)),
        }))}
      />
    )
  }
  return (
    <Navigator
      title="ONNX 模型"
      selected={id || data[0]?.id || ""}
      error={error}
      loading={isFetching && !data.length}
      refresh={() => void refetch()}
      items={data.map((m) => ({
        id: m.id,
        label: m.name,
        icon: Box,
        tone: m.state === "failed" ? "negative" : m.state === "ready" ? undefined : "context",
        section: m.origin === "export" ? "训练导出" : "自定义模型",
        detail: `${m.precision ? `${m.precision.toUpperCase()} · ` : ""}${modelStates[m.state]} · ${m.manifest ? `${m.manifest.shape[1]} 圈 × ${m.manifest.shape[3]} 点` : dateTime(m.createdAt)}`,
        open: () => onOpen(m.id),
      }))}
    />
  )
}
