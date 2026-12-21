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
import { type ReactNode, useDeferredValue, useState } from "react"
import { type Experiment, experimentKinds, experimentTask } from "../../contracts/http/experiments"
import { componentId, registryQuery } from "../features/components/queries"
import { datasetsQuery, partitionItems, selectedPartition } from "../features/datasets/queries"
import { experimentColor, experimentState, experimentStatus, experimentsQuery } from "../features/experiments/queries"
import { groupDetail, groupSearch, selectedGroup, useModelLibrary } from "../features/models/library"
import { studiesQuery, status as studyStatus } from "../features/studies/queries"
import { compareNames, count, dateTime } from "../ui/format"
import "./research.css"

interface Item {
  id: string
  label: string
  fullName?: string
  detail: string
  section: string
  subsection?: string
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

function groupItems(items: Item[], field: "section" | "subsection") {
  const groups = new Map<string, Item[]>()
  for (const item of items) {
    const key = item[field] ?? ""
    const rows = groups.get(key)
    if (rows) rows.push(item)
    else groups.set(key, [item])
  }
  return Array.from(groups)
}

function revealSelection(button: HTMLButtonElement | null) {
  if (!button) return
  for (let group = button.closest("details"); group; group = group.parentElement?.closest("details") ?? null)
    group.open = true
  button.scrollIntoView({ block: "nearest", inline: "nearest" })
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
  const matches = query
    ? items.filter((item) =>
        [item.label, item.detail, item.section, item.subsection, item.fullName].join(" ").toLowerCase().includes(query),
      )
    : items
  const found = matches.length
  // 普通实验与联邦模拟由服务端按创建时间返回。只排序本地分组，保留查询缓存和当前选中项。
  const sections = groupItems(matches, "section").sort(
    ([a, left], [b, right]) =>
      Number(!!left[0]?.sectionLast) - Number(!!right[0]?.sectionLast) || (order === "name" ? compareNames(a, b) : 0),
  )
  if (order === "name") for (const [, rows] of sections) rows.sort((a, b) => compareNames(a.label, b.label))
  function section(label: string, rows: Item[], nested = false): ReactNode {
    const grouped = !nested && !!rows[0]?.subsection
    const content = grouped
      ? groupItems(rows, "subsection").map(([key, items]) => section(key, items, true))
      : rows.map(({ id, label, fullName, detail, icon: Icon, tone, open }) => (
          <button
            key={id}
            ref={!query && id === selected ? revealSelection : undefined}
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
    if (rows[0]?.standalone) return content
    return (
      <details key={`${!!query}:${label}`} open={!grouped || !!query}>
        <summary>
          {label} <span>{count(rows.length)}</span>
        </summary>
        <div className="tree-branch">{content}</div>
      </details>
    )
  }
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
        {sections.map(([label, rows]) => section(label, rows))}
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
        ? `${e.kind === "federated" ? "Round" : "Epoch"} ${e.epoch}/${e.epochs}`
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
          section: e.archived ? "已归档" : experimentTask(e),
          subsection: e.archived ? experimentTask(e) : undefined,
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
  const { groups, weights, models, loading } = useModelLibrary()
  return (
    <Navigator
      title="模型库"
      selected={selectedGroup(groups, id)?.id ?? ""}
      error={weights.error ?? models.error}
      loading={loading}
      refresh={() => {
        void weights.refetch()
        void models.refetch()
      }}
      items={groups.map((group) => ({
        id: group.id,
        label: group.name,
        fullName: groupSearch(group),
        detail: groupDetail(group),
        icon: Box,
        section: group.run?.config.model ?? (group.assets[0]?.origin === "upload" ? "导入的 ONNX" : "其他导出"),
        sectionLast: !group.run,
        open: () => onOpen(group.id),
      }))}
    />
  )
}
