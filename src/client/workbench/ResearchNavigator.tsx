import { useQuery } from "@tanstack/react-query"
import { Button, Input, Spin } from "antd"
import {
  Archive,
  Blocks,
  Box,
  ChartScatter,
  CheckCircle2,
  CircleAlert,
  CircleDashed,
  FileCode2,
  Layers3,
  List,
  type LucideIcon,
  Network,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react"
import { useDeferredValue, useEffect, useRef, useState } from "react"
import { type Experiment, experimentKinds } from "../../contracts/http/experiments"
import { pointsPerCycle } from "../../contracts/http/models"
import { componentId, registryQuery } from "../features/components/queries"
import { datasetsQuery, partitionItems, selectedPartition } from "../features/datasets/queries"
import { experimentColor, experimentState, experimentStatus, experimentsQuery } from "../features/experiments/queries"
import { modelStates, modelsQuery, weightKey, weightsQuery } from "../features/models/queries"
import { studiesQuery, status as studyStatus } from "../features/studies/queries"
import { compareNames, count, dateTime, inputShape } from "../ui/format"
import "./research.css"

interface Item {
  id: string
  label: string
  fullName?: string
  detail: string
  section: string
  sectionLast?: boolean
  standalone?: boolean
  icon: LucideIcon
  tone?: string
  open: () => void
}

interface Props {
  title: string
  selected: string
  items: Item[]
  order?: "name" | "created"
  total?: number
  loading: boolean
  error: Error | null
  refresh: () => void
  showList?: () => void
}

function Navigator({
  title,
  selected,
  items,
  order = "name",
  total = items.length,
  loading,
  error,
  refresh,
  showList,
}: Props) {
  const [filter, setFilter] = useState("")
  const query = useDeferredValue(filter).trim().toLowerCase()
  const selectedButton = useRef<HTMLButtonElement>(null)
  const present = items.some((item) => item.id === selected)
  useEffect(() => {
    if (present && !query && selected) {
      const button = selectedButton.current
      const group = button?.closest("details")
      if (group) group.open = true
      button?.scrollIntoView({ block: "nearest", inline: "nearest" })
    }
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
  // 普通实验与联邦模拟由服务端按创建时间返回。只排序本地分组，保留查询缓存和当前选中项。
  const sections = Array.from(groups).sort(
    ([a, left], [b, right]) =>
      Number(!!left[0]?.sectionLast) - Number(!!right[0]?.sectionLast) || (order === "name" ? compareNames(a, b) : 0),
  )
  if (order === "name") for (const [, rows] of sections) rows.sort((a, b) => compareNames(a.label, b.label))
  return (
    <aside className="resources research" aria-label={title}>
      <header>
        <h2>{title}</h2>
        {showList && (
          <Button
            type="text"
            size="small"
            aria-label={`打开${title}列表`}
            title="打开列表"
            icon={<List size={15} />}
            onClick={showList}
          />
        )}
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
        {sections.map(([section, rows]) => {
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

type Picker<T = string> = { id: T; onOpen: (value: T) => void }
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
      items={data.map((c) => ({
        id: componentId(c),
        label: c.type,
        fullName: `${c.filename} ${c.scope} ${c.summary}`,
        section: c.state === "deleted" ? "已删除" : c.scope,
        sectionLast: c.state === "deleted",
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
      }))}
    />
  )
}
export function DatasetNavigator({
  version,
  split,
  onOpen,
}: {
  version?: string
  split?: string
  onOpen: (version: string, split?: string) => void
}) {
  const { data = [], error, isFetching, refetch } = useQuery(datasetsQuery)
  const items = partitionItems(data)
  const selected = selectedPartition(items, version, split)
  return (
    <Navigator
      title="数据划分"
      selected={selected?.id ?? ""}
      error={error}
      loading={isFetching}
      refresh={() => void refetch()}
      items={items.map(({ id, label, version, split }) => ({
        id,
        label,
        fullName: `${version.sourceName} · ${dateTime(version.createdAt)}`,
        detail: split
          ? split.mode === "inference"
            ? `仅推理 · ${count(split.counts.test)} 块`
            : [
                split.counts.train && `训练 ${count(split.counts.train)}`,
                split.counts.validation && `验证 ${count(split.counts.validation)}`,
                split.counts.test && `测试 ${count(split.counts.test)}`,
              ]
                .filter(Boolean)
                .join(" · ")
          : `待划分 · ${count(version.contents)} 块电芯`,
        section: "数据划分",
        standalone: true,
        icon: split ? Layers3 : FileCode2,
        open: () => onOpen(version.id, split?.id),
      }))}
    />
  )
}

function experimentDetail(e: Experiment) {
  const progress = e.controlsRunning
    ? `${e.controlsRunning} 项对照进行中`
    : e.running && e.planned > 1
      ? `微调 ${e.completed}/${e.planned} 项`
      : e.running && e.epochs && e.epoch
        ? `${e.epoch}/${e.epochs} 轮`
        : e.model
  return `${experimentStatus(e)} · ${progress}`
}

export function ExperimentNavigator({
  id,
  onOpen,
  showList,
}: {
  id: string
  onOpen: (item: Experiment) => void
  showList: () => void
}) {
  const { data = [], error, isFetching, refetch } = useQuery(experimentsQuery)
  return (
    <Navigator
      title="实验"
      order="created"
      selected={id}
      error={error}
      loading={isFetching}
      showList={showList}
      refresh={() => void refetch()}
      items={data
        .filter((e) => e.kind !== "federated")
        .map((e) => ({
          id: e.id,
          label: e.name,
          detail: experimentDetail(e),
          fullName: `${experimentKinds[e.kind]} · ${e.dataset} · 创建于 ${dateTime(e.createdAt)}`,
          sectionLast: e.archived,
          section: e.archived ? "已归档" : "实验",
          standalone: !e.archived,
          icon: e.archived
            ? Archive
            : e.running || e.controlsRunning
              ? CircleDashed
              : experimentState(e) === "succeeded"
                ? CheckCircle2
                : e.state
                  ? CircleAlert
                  : FileCode2,
          tone: experimentColor(e),
          open: () => onOpen(e),
        }))}
    />
  )
}

export function FederationNavigator({ id, onOpen }: { id: string; onOpen: (item: Experiment) => void }) {
  const { data = [], error, isFetching, refetch } = useQuery(experimentsQuery)
  return (
    <Navigator
      title="联邦模拟"
      order="created"
      selected={id}
      error={error}
      loading={isFetching}
      refresh={() => void refetch()}
      items={data
        .filter((e) => e.kind === "federated")
        .map((e) => ({
          id: e.id,
          label: e.name,
          detail: experimentDetail(e),
          sectionLast: e.archived,
          section: e.archived ? "已归档" : "模拟方案",
          fullName: `创建于 ${dateTime(e.createdAt)}`,
          tone: experimentColor(e),
          icon: Network,
          open: () => onOpen(e),
        }))}
    />
  )
}

export function ModelNavigator({ id, onOpen }: Picker) {
  const { data = [], error, isFetching, refetch } = useQuery(modelsQuery)
  const weights = useQuery(weightsQuery)
  if (!id || id.startsWith(weightKey(""))) {
    return (
      <Navigator
        key="weights"
        title="训练权重"
        selected={id === weightKey("") || !id ? weightKey(weights.data?.[0]?.id ?? "") : id}
        error={weights.error}
        loading={weights.isLoading}
        refresh={() => void weights.refetch()}
        items={(weights.data ?? []).map((w) => ({
          id: weightKey(w.id),
          label: w.name,
          icon: Box,
          section: w.config.model,
          detail: `${inputShape(w.config)} · ${dateTime(w.createdAt).slice(5)}`,
          open: () => onOpen(weightKey(w.id)),
        }))}
      />
    )
  }
  const names = new Map<string, number>()
  for (const model of data) names.set(model.displayName, (names.get(model.displayName) ?? 0) + 1)
  return (
    <Navigator
      key="onnx"
      title="ONNX 导出"
      selected={id && id !== "onnx" ? id : (data[0]?.id ?? "")}
      error={error}
      loading={isFetching && !data.length}
      refresh={() => void refetch()}
      items={data.map((m) => {
        const prefix = m.sourceName && `${m.sourceName} · `
        const label = prefix && m.displayName.startsWith(prefix) ? m.displayName.slice(prefix.length) : m.displayName
        const precision = m.precision?.toUpperCase()
        const hint =
          m.manifest && names.get(m.displayName) === 1
            ? `${m.manifest.shape[1]} 圈 × ${pointsPerCycle(m.manifest.shape)} 点`
            : dateTime(m.createdAt)
        return {
          id: m.id,
          label,
          fullName: label !== m.displayName ? m.displayName : undefined,
          icon: Box,
          tone: m.state === "failed" ? "negative" : m.state === "ready" ? undefined : "context",
          section: m.origin === "export" ? m.sourceName || "训练导出" : "历史导入",
          sectionLast: m.origin === "upload",
          detail: `${precision && !label.endsWith(precision) ? `${precision} · ` : ""}${modelStates[m.state]} · ${hint}`,
          open: () => onOpen(m.id),
        }
      })}
    />
  )
}
