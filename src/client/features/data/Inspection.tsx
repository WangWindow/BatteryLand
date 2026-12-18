import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Modal, Pagination, Progress, Radio, Select, Spin } from "antd"
import { DatabaseZap, LoaderCircle, Pause, Play, Square, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import type { InspectionJob, SelectionInfo } from "../../../contracts/http/catalog"
import {
  defaultQuery,
  type FileQuery,
  type InspectionRequest,
  pageSize,
  type Source,
  selectedFiles,
} from "../../../contracts/http/data"
import { request } from "../../api/http"
import { useEnvironmentNotice } from "../../ui/EnvironmentNotice"
import { count, size } from "../../ui/format"
import { getPreference, setPreference } from "../../ui/preferences"
import { hasFileFilters } from "./catalog"
import { filesQuery, inspectionPlan, inspectionQuery, refreshProfiles } from "./queries"
import { totals } from "./summary"

function active(job?: InspectionJob | null) {
  return job?.state === "running" || job?.state === "stopping"
}

/** One observer keeps progress and reports current even after leaving the directory. */
export function InspectionStatus({ onOpen }: { onOpen: (sourceId: string) => void }) {
  const cache = useQueryClient()
  const { data: job } = useQuery({
    ...inspectionQuery,
    refetchInterval: (q) => (active(q.state.data) ? 1200 : 20_000),
  })
  // Keep progress responsive without rebuilding every open table and chart for every file.
  const lastRefresh = useRef(0)
  useEffect(() => {
    if (!job) return
    const now = Date.now()
    if (active(job) && (!job.completed || now - lastRefresh.current < 5_000)) return
    lastRefresh.current = now
    void refreshProfiles(cache, job.sourceId)
  }, [cache, job])
  if (!job || !active(job)) return null
  return (
    <button type="button" title={job.reason ?? job.current ?? "分析索引进度"} onClick={() => onOpen(job.sourceId)}>
      {job.paused ? <Pause /> : <LoaderCircle className="spinning" />} 索引 {count(job.completed)} / {count(job.total)}{" "}
      · {job.reason ?? `并行 ${job.inFlight}`}
    </button>
  )
}

export function SelectedStats({ info, label = "已选" }: { info: SelectionInfo; label?: string }) {
  return (
    <>
      <p>
        {label} <strong>{count(info.count)}</strong> 个文件，共 {size(info.bytes)}。有效寿命标签 {count(info.labelled)}{" "}
        个。
      </p>
      <div className="selection-groups">
        {info.groups.map(({ name, count: n }) => (
          <span key={name}>
            {name} <b>{count(n)}</b>
          </span>
        ))}
      </div>
      <p>
        已建索引 {count(info.reviewed)} 个，待复核 {count(info.problems)} 个，读取失败 {count(info.failed)} 个。
        {info.outdated > 0 && <>另有 {count(info.outdated)} 个旧索引需补充轨迹和核验记录。</>}
      </p>
    </>
  )
}

function InspectionFiles({ id, query, remaining }: { id: string; query: FileQuery; remaining: boolean }) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const files = useQuery({
    ...filesQuery(id, {
      ...query,
      page,
      sort: "group",
      order: "asc",
      review: remaining && (!query.review || query.review === "all") ? "incomplete" : query.review,
    }),
    enabled: open,
    staleTime: 0,
  })
  return (
    <div>
      <button type="button" aria-expanded={open} className="link" onClick={() => setOpen(!open)}>
        {open ? "收起文件清单" : "查看本次处理的文件"}
      </button>
      {open &&
        (files.error ? (
          <p className="negative">{files.error.message}</p>
        ) : files.data ? (
          <>
            <ul className="preview-files" key={page}>
              {files.data.items.map((file) => (
                <li key={file.id}>
                  {file.group}/{file.name}
                </li>
              ))}
            </ul>
            <Pagination
              size="small"
              simple
              current={files.data.page}
              onChange={setPage}
              total={files.data.total}
              pageSize={pageSize}
              hideOnSinglePage
            />
          </>
        ) : (
          <Spin size="small" />
        ))}
    </div>
  )
}

type Range = "source" | "matches" | "selected"

interface InspectionScope {
  source: Source
  sources?: Source[]
  query: FileQuery
  preferSelection?: boolean
}

function IndexDialog({ id, context, onClose }: { id: string; context?: InspectionScope; onClose: () => void }) {
  const cache = useQueryClient()
  const [sourceId, setSourceId] = useState(id)
  const source = context?.sources?.find((s) => s.id === sourceId) ?? context?.source
  const { files, selected } = totals(source)
  const selectionOnly = context && !hasFileFilters(context.query, selectedFiles)
  const filtered = !!context && !selectionOnly && hasFileFilters(context.query)
  const [range, setRange] = useState<Range>(() => {
    if (!context || selectionOnly) return "selected"
    if (filtered) return "matches"
    return context.preferSelection && selected ? "selected" : "source"
  })
  const query = range === "selected" ? selectedFiles : range === "matches" && context ? context.query : defaultQuery
  const { data, error, refetch, isFetching } = useQuery(inspectionPlan(sourceId, query))
  const environment = useEnvironmentNotice("reader", onClose)
  const [all, setAll] = useState(false)
  const inspect = useMutation({
    mutationFn: (body: InspectionRequest) =>
      request<InspectionJob>(`sources/${sourceId}/inspections`, { method: "POST", body: JSON.stringify(body) }),
    onSuccess: (job) => {
      cache.setQueryData(inspectionQuery.queryKey, job)
      onClose()
    },
    onError: () => void refetch(),
  })
  const remaining = data ? data.count - data.reviewed + data.outdated : 0
  const scope = all || !remaining ? "all" : "remaining"
  const n = scope === "all" ? data?.count : remaining
  const changeRange = (next: Range) => {
    setRange(next)
    setAll(false)
    inspect.reset()
  }
  return (
    <Modal
      open
      title="建立分析索引"
      centered
      styles={{ body: { maxHeight: "max(120px, calc(100dvh - 160px))", overflowY: "auto" } }}
      width={550}
      onCancel={onClose}
      okText={n ? `${!remaining ? "重新核对" : "开始建立"} · ${count(n)} 个文件` : "开始建立"}
      okButtonProps={{ disabled: environment.blocked || !n || !!error || isFetching }}
      confirmLoading={inspect.isPending}
      cancelButtonProps={{ disabled: inspect.isPending }}
      closable={!inspect.isPending}
      mask={{ closable: !inspect.isPending }}
      keyboard={!inspect.isPending}
      onOk={() => data && n && inspect.mutate({ key: data.key, query, scope, trusted: true })}
    >
      <div className="index-dialog">
        {environment.notice}
        <p>提取电芯材料、容量、充放电协议和温度，检查循环与信号质量。完成后可在概览中按这些维度分析。</p>
        {context?.sources ? (
          <Select
            aria-label="建立索引的数据源"
            value={sourceId}
            disabled={inspect.isPending}
            options={context.sources.map((s) => ({ label: `${s.name} · ${s.id.slice(0, 8)}`, value: s.id }))}
            onChange={(value) => {
              setSourceId(value)
              changeRange(filtered ? "matches" : "source")
            }}
          />
        ) : (
          source && <strong className="index-source">{source.name}</strong>
        )}
        {context && (
          <Radio.Group
            aria-label="索引范围"
            value={range}
            disabled={inspect.isPending}
            onChange={(e) => changeRange(e.target.value)}
          >
            <Radio value="source">整个数据源（{count(files)}）</Radio>
            {filtered && <Radio value="matches">当前目录范围（所有页）</Radio>}
            <Radio value="selected" disabled={!selected}>
              已选文件（{count(selected)}）
            </Radio>
          </Radio.Group>
        )}
        {data ? (
          data.count ? (
            <>
              <SelectedStats info={data} label="范围内共" />
              {remaining > 0 && remaining < data.count && (
                <Radio.Group
                  aria-label="处理方式"
                  value={scope}
                  disabled={inspect.isPending}
                  onChange={(e) => setAll(e.target.value === "all")}
                >
                  <Radio value="remaining">补建缺失、旧版和失败项（{count(remaining)}）</Radio>
                  <Radio value="all">重新核对全部</Radio>
                </Radio.Group>
              )}
              {!remaining && <span className="positive">此范围内的文件均已建立分析索引，可重新核对原文件。</span>}
              <p className="fine-print">
                调度器根据当前任务、主机负载和可用内存自动分配并行数。优先响应查看曲线和运行实验。
              </p>
              <InspectionFiles
                id={sourceId}
                query={query}
                key={`${sourceId}.${range}.${scope}`}
                remaining={scope === "remaining"}
              />
            </>
          ) : (
            <Alert type="info" title="此范围没有匹配的文件，请更换索引范围。" />
          )
        ) : (
          !error && <Spin />
        )}
        <p className="fine-print">
          请核实所有 PKL
          的来源后再开始。以只读方式解析，按内容复用报告，不改变已选文件。切换页面后仍会继续，可以随时停止。
        </p>
        {(inspect.error || error) && <Alert type="error" title={(inspect.error ?? error)?.message} />}
      </div>
    </Modal>
  )
}

interface ButtonProps {
  id: string
  disabled?: boolean
  context?: InspectionScope
}

export function InspectionButton({ id, disabled, context }: ButtonProps) {
  const [show, setShow] = useState(false)
  const { data: job } = useQuery(inspectionQuery)
  return (
    <>
      <Button
        icon={<DatabaseZap size={15} />}
        disabled={disabled || active(job)}
        onClick={() => setShow(true)}
        title={active(job) ? "已有分析索引任务在运行，点击底部进度查看" : "提取材料、工况和信号质量，支持按范围补建"}
      >
        {active(job) ? "正在建立索引" : "建立分析索引"}
      </Button>
      {show && <IndexDialog id={id} context={context} onClose={() => setShow(false)} />}
    </>
  )
}

export function InspectionControls({ job }: { job: InspectionJob }) {
  const cache = useQueryClient()
  const { message } = App.useApp()
  const action = useMutation({
    mutationFn: (op: "pause" | "resume" | "stop") =>
      request<InspectionJob>(`inspections/${job.id}${op === "stop" ? "" : `/${op}`}`, {
        method: op === "stop" ? "DELETE" : "POST",
      }),
    onSuccess: async (current) => {
      await cache.cancelQueries({ queryKey: inspectionQuery.queryKey })
      cache.setQueryData(inspectionQuery.queryKey, current)
      void cache.invalidateQueries({ queryKey: ["logs"] })
    },
    onError: (error) => void message.error(error.message),
  })
  if (job.state === "stopping") return <span className="context">正在等待已开始的文件</span>
  if (job.state !== "running") return null
  return (
    <>
      <Button
        size="small"
        icon={job.paused ? <Play size={12} /> : <Pause size={12} />}
        disabled={action.isPending}
        onClick={() => action.mutate(job.paused ? "resume" : "pause")}
      >
        {job.paused ? "继续建立" : "暂停建立"}
      </Button>
      <Button
        size="small"
        icon={<Square size={12} />}
        disabled={action.isPending}
        onClick={() => action.mutate("stop")}
      >
        停止建立
      </Button>
    </>
  )
}

export function InspectionProgress({ id, onFailed }: { id?: string; onFailed: (sourceId: string) => void }) {
  const { data: job } = useQuery(inspectionQuery)
  const [hidden, setHidden] = useState(() => getPreference("dismissedInspection"))
  if (!job || (id && job.sourceId !== id) || job.id === hidden) return null
  if (active(job))
    return (
      <div className="inspection-row" role="status">
        <strong>
          分析索引 {count(job.completed)} / {count(job.total)}
        </strong>
        <code className="context desktop">{job.id.slice(0, 8)}</code>
        <Progress size="small" showInfo={false} percent={(100 * job.completed) / job.total} />
        <span className="context truncate" title={job.current ?? ""}>
          {job.reason ?? `并行 ${job.inFlight} · ${job.current ?? "准备中"}`}
        </span>
        <InspectionControls job={job} />
      </div>
    )
  return (
    <div className="inspection-row" role="status">
      <span className={job.error ? "negative" : "context"}>
        {job.error ??
          `分析索引${job.state === "completed" ? "完成" : "已停止"} · 已处理 ${count(job.completed)} / ${count(job.total)} 个文件 · 峰值并行 ${job.peakWorkers} · 复用 ${count(job.reused)} 份报告`}
      </span>
      <code className="context desktop" title="批次标识，可在日志历史中搜索">
        {job.id.slice(0, 8)}
      </code>
      {!!job.failed && (
        <button className="link" type="button" onClick={() => onFailed(job.sourceId)}>
          查看失败项（{count(job.failed)}）
        </button>
      )}
      <span className="spacer" />
      <Button
        type="text"
        size="small"
        aria-label="关闭进度"
        icon={<X size={15} />}
        onClick={() => {
          setHidden(job.id)
          setPreference("dismissedInspection", job.id)
        }}
      />
    </div>
  )
}
