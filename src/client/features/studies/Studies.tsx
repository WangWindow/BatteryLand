import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Progress, Select, Spin } from "antd"
import { Copy, Database, Download, Plus, Square, Trash2 } from "lucide-react"
import { useState } from "react"
import type { CacheCleanup } from "../../../contracts/http/signals"
import type { StudyDetail } from "../../../contracts/http/studies"
import { request } from "../../api/http"
import { AsyncView } from "../../ui/AsyncView"
import { download } from "../../ui/download"
import { feature } from "../../ui/feature"
import { compareNames, count, dateTime, downloadPrefix, size } from "../../ui/format"
import { useResourceSidebar } from "../../workbench/navigation"
import { openSettings } from "../../workbench/settingsLocation"
import type { OpenPoint } from "./Projection"
import { detailQuery, status, studiesQuery } from "./queries"
import { type Draft, defaults, StudySetup } from "./StudySetup"
import "./studies.css"

const Report = feature(() => import("./Report"))
interface Props {
  id: string
  onSelect: (id: string) => void
  onPreview: OpenPoint
  onDatasets: () => void
  onWeights: (id?: string) => void
  dark: boolean
}

function Cache() {
  const { modal, message } = App.useApp()
  const client = useQueryClient()
  const info = useQuery({
    queryKey: ["studies", "cache"],
    queryFn: ({ signal }) =>
      request<{ cacheEntries: number; cacheBytes: number; cacheLimit: number }>("studies/cache", { signal }),
  })
  const clear = useMutation({
    mutationFn: () => request<CacheCleanup>("studies/cache", { method: "DELETE" }),
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: ["studies"] })
      message.success(`已清理 ${result.removed} 份缓存`)
    },
    onError: (error) => void message.error(error.message),
  })
  return (
    <div className="study-row context">
      <Database size={14} />
      {info.data ? (
        <span>
          域分析缓存 · {info.data.cacheEntries} 份 · {size(info.data.cacheBytes)} / {size(info.data.cacheLimit)}
        </span>
      ) : (
        info.error?.message
      )}
      <span className="spacer" />
      <Button
        size="small"
        type="text"
        disabled={!info.data?.cacheEntries || clear.isPending}
        onClick={() =>
          modal.confirm({
            title: "清理本机域分析缓存？",
            content: "已保存的报告、原始数据与模型保留。下次分析需要重新提取特征。",
            okText: "清理",
            cancelText: "取消",
            onOk: () => clear.mutate(),
          })
        }
      >
        清理缓存
      </Button>
    </div>
  )
}

function StudyResult({
  study: job,
  dark,
  onPreview,
  onSelect,
  onCopy,
}: Pick<Props, "dark" | "onPreview" | "onSelect"> & { study: StudyDetail; onCopy: (names?: string[]) => void }) {
  const { message, modal } = App.useApp()
  const client = useQueryClient()
  const active = job.finishedAt === null
  const action = useMutation({
    mutationFn: () => request(`studies/${job.id}${active ? "/cancel" : ""}`, { method: active ? "POST" : "DELETE" }),
    onSuccess: () => {
      if (!active) onSelect("")
      void client.invalidateQueries({ queryKey: ["studies"] })
      void client.invalidateQueries({ queryKey: ["runs"] })
      void client.invalidateQueries({ queryKey: ["logs"] })
    },
    onError: (err) => void message.error(err.message),
  })
  const spec = job.spec
  const reasons = new Map<string, number>()
  for (const { cell, reason } of job.issues) {
    const message = `${cell} · ${reason}`
    reasons.set(message, (reasons.get(message) ?? 0) + 1)
  }
  function remove() {
    modal.confirm({
      title: active ? "停止域分析？" : "删除这份域分析报告？",
      content: active ? "已提取的缓存可供新任务复用。" : `将移除“${job.name}”及其配置和统计结果，保留源数据和模型。`,
      okText: active ? "停止分析" : "删除报告",
      cancelText: "返回",
      okButtonProps: { danger: true },
      onOk: () => action.mutate(),
    })
  }
  return (
    <article className="study-result">
      <div className="study-row">
        <strong>{job.name}</strong>
        <span className={job.state === "ready" ? "positive" : job.state === "failed" ? "negative" : "context"}>
          {status[job.state]}
        </span>
        <span className="spacer" />
        <Button size="small" icon={<Copy size={14} />} onClick={() => onCopy()}>
          复用配置
        </Button>
        {job.report && (
          <Button
            size="small"
            icon={<Download size={14} />}
            onClick={() => download(`${downloadPrefix(job)}.json`, JSON.stringify(job, null, 2))}
          >
            导出报告
          </Button>
        )}
        <Button
          danger
          size="small"
          icon={active ? <Square size={13} /> : <Trash2 size={14} />}
          onClick={remove}
          loading={action.isPending}
        >
          {active ? "停止分析" : "删除报告"}
        </Button>
      </div>
      <div className="context">
        {job.network ?? "物理特征"} · {spec.level === "cell" ? "电池级" : job.network ? "窗口级" : "循环级"} · 步长{" "}
        {spec.stride} · 每块上限 {spec.limit || "不限"} · {dateTime(job.createdAt)}
      </div>
      <details className="study-spec">
        <summary>输入与配置</summary>
        {job.groups.map((g) => (
          <p key={g.key}>
            {spec.sources.includes(g.key) ? "源域" : "目标域"} · {g.name} · {count(g.count)} 块
          </p>
        ))}
        <pre>{JSON.stringify(spec, null, 2)}</pre>
      </details>
      {active && (
        <Progress percent={Math.floor((job.completed / Math.max(1, job.total)) * 100)} status="active" size="small" />
      )}
      <div className="study-row">
        <span className={job.state === "failed" ? "negative" : "context"}>{job.message}</span>
        {active && (
          <button type="button" className="link" onClick={() => openSettings("tasks")}>
            查看调度进度
          </button>
        )}
      </div>
      {!!job.issues.length && (
        <details>
          <summary className="caution">
            未纳入 {count(job.failed)} 个文件 · 显示前 {job.issues.length} 条原因
          </summary>
          {Array.from(reasons, ([message, n]) => (
            <div key={message}>
              {message}
              {n > 1 && ` × ${n}`}
            </div>
          ))}
        </details>
      )}
      {job.report && (
        <AsyncView label="特征分析报告">
          <Report data={job.report} dark={dark} onPreview={onPreview} onExclude={onCopy} />
        </AsyncView>
      )}
    </article>
  )
}

export default function Studies({ id, onSelect, onDatasets, onWeights, onPreview, dark }: Props) {
  const sidebar = useResourceSidebar()
  const [draft, setDraft] = useState<Draft>({ name: "", spec: defaults })
  const list = useQuery({ ...studiesQuery, enabled: !sidebar })
  const query = useQuery(detailQuery(id))
  const item = query.data
  function create() {
    setDraft({ name: "", spec: defaults })
    onSelect("")
  }
  function copy(names: string[] = []) {
    if (!item) return
    setDraft({
      name: `${item.name.slice(0, 90)} · 副本`,
      spec: { ...item.spec, exclude: Array.from(new Set([...(item.spec.exclude ?? []), ...names])) },
    })
    onSelect("")
  }
  return (
    <div className="page studies">
      <div className="page-heading">
        <h1>域差异分析</h1>
        {!sidebar && (
          <Select
            placeholder="历史分析"
            aria-label="历史分析"
            showSearch={{ optionFilterProp: "label" }}
            value={id || undefined}
            className="study-history"
            options={(list.data ?? [])
              .toSorted((a, b) => compareNames(a.name, b.name))
              .map((s) => ({ value: s.id, label: `${s.name} · ${dateTime(s.createdAt)}` }))}
            onChange={onSelect}
          />
        )}
        <span className="spacer" />
        {id && (
          <Button type="primary" icon={<Plus size={15} />} onClick={create}>
            新建分析
          </Button>
        )}
      </div>
      {!id ? (
        <>
          <StudySetup draft={draft} onEdit={setDraft} onOpen={onSelect} onWeights={onWeights} onDatasets={onDatasets} />
          <Cache />
        </>
      ) : query.error ? (
        <Alert
          type="error"
          title={query.error.message}
          action={<Button onClick={() => query.refetch()}>重试</Button>}
        />
      ) : !item ? (
        <Spin />
      ) : (
        <StudyResult key={id} study={item} onPreview={onPreview} onSelect={onSelect} dark={dark} onCopy={copy} />
      )}
    </div>
  )
}
