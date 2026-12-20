import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Empty, Pagination, Progress, Segmented, Spin, Tabs } from "antd"
import { RefreshCw, Trash2 } from "lucide-react"
import { useState } from "react"
import type { Library } from "../../contracts/http/data"
import { deviceName } from "../../contracts/http/devices"
import {
  type FinishedTask,
  type HistoryGroup,
  parallelSchema,
  type Task,
  type TaskHistory,
} from "../../contracts/http/system"
import { activityQuery } from "../api/activity"
import { request } from "../api/http"
import { InspectionControls } from "../features/data/Inspection"
import { inspectionQuery } from "../features/data/queries"
import { stateNames } from "../features/runs/queries"
import { count, dateTime } from "../ui/format"
import { openSettings } from "./settingsLocation"
import "./schedule.css"

type Entry = Task | FinishedTask
const kinds = {
  study: "域分析",
  run: "运行",
  model: "模型",
  diagnose: "域诊断",
  weight: "检查权重",
  inspection: "索引",
}
const endpoints = { study: "studies", run: "runs", model: "models", weight: "weights", diagnose: "transfer/analyses" }
interface Props {
  library: Library
  onOpen: (task: Task) => void
  onInspect: (id: string) => void
}

function Parallelism({ value }: { value: number }) {
  const cache = useQueryClient()
  const update = useMutation({
    mutationFn: (parallelism: number) =>
      request("training/parallelism", { method: "PUT", body: JSON.stringify({ parallelism }) }),
    onSuccess: () =>
      Promise.all(
        [["training"], ["runs", "activity"], ["runs", "status"]].map((queryKey) =>
          cache.invalidateQueries({ queryKey }),
        ),
      ),
  })
  return (
    <div className="setting-row">
      <div>
        <h2>最大并行任务数</h2>
        <p className="fine-print">
          训练、诊断、模型操作与索引共用名额。索引按批次占一个名额，读取进程随负载调整。降低上限不会中断任务。
        </p>
        {update.error && <p className="negative">{update.error.message}</p>}
      </div>
      <Segmented<number>
        aria-label="最大并行任务数"
        value={update.isPending ? update.variables : value}
        options={Array.from({ length: parallelSchema.properties.parallelism.maximum }, (_, i) => i + 1)}
        onChange={(next) => update.mutate(next)}
        disabled={update.isPending}
      />
    </div>
  )
}

function EntryRow({
  task,
  onChoose,
  onStop,
  busy,
}: {
  task: Entry
  onChoose: () => void
  onStop?: (task: Task) => void
  busy: boolean
}) {
  const { state, epoch, epochs, createdAt, finishedAt } = task
  const status = state === "ready" ? "已完成" : stateNames[state]
  const positive = state === "succeeded" || state === "ready"
  return (
    <div className="schedule-row">
      <div>
        <button type="button" className="link" onClick={onChoose}>
          {task.number
            ? `R${task.number} · `
            : task.kind === "model" || task.kind === "study"
              ? `${kinds[task.kind]} · `
              : ""}
          {task.name}
        </button>
        <small className="context">{task.message}</small>
      </div>
      <div>
        <span className={positive ? "positive" : state === "failed" ? "negative" : finishedAt ? "caution" : ""}>
          {status}
        </span>
        <small className="context">
          {deviceName(task.device)}
          {epochs > 0 && ` · ${count(epoch)} / ${count(epochs)}`}
        </small>
      </div>
      <div className="context">
        <small>提交 {dateTime(createdAt)}</small>
        {finishedAt && <small>结束 {dateTime(finishedAt)}</small>}
      </div>
      <div className="schedule-action">
        {task.kind !== "inspection" && onStop && (
          <Button size="small" danger disabled={busy || state === "stopping"} onClick={() => onStop(task)}>
            {state === "queued" ? "取消排队" : "停止任务"}
          </Button>
        )}
        {finishedAt && (
          <Button size="small" onClick={onChoose}>
            {task.kind === "inspection" ? "查看目录" : "查看详情"}
          </Button>
        )}
      </div>
    </div>
  )
}

export default function Schedule({ library, onOpen, onInspect }: Props) {
  const { message, modal } = App.useApp()
  const cache = useQueryClient()
  const [group, setGroup] = useState<HistoryGroup>("success")
  const [page, setPage] = useState(1)
  const activity = useQuery({ ...activityQuery, refetchInterval: 2400, staleTime: 0 })
  const data = activity.data
  const batch = useQuery({
    ...inspectionQuery,
    refetchInterval: (q) => (q.state.data && !q.state.data.finishedAt ? 1200 : 5000),
  })
  const job = batch.data && !batch.data.finishedAt ? batch.data : undefined
  const params = new URLSearchParams({ group, offset: String((page - 1) * 30) })
  const history = useQuery({
    queryKey: ["runs", "tasks", group, page],
    queryFn: ({ signal }) => request<TaskHistory>(`activity/history?${params}`, { signal }),
    refetchInterval: 6000,
  })
  const records = history.data
  const total = records?.[group] ?? 0
  const refresh = () =>
    Promise.all(
      [["runs"], ["models"], ["weights"], ["logs"], ["inspections"], ["transfer"]].map((queryKey) =>
        cache.invalidateQueries({ queryKey }),
      ),
    )
  const cancel = useMutation({
    mutationFn: (task: Task) => request(`${endpoints[task.kind]}/${task.id}/cancel`, { method: "POST" }),
    onSuccess: () => void message.success("已请求停止任务"),
    onError: (err) => void message.error(err.message),
    onSettled: refresh,
  })
  const dismiss = useMutation({
    mutationFn: (key: string) =>
      request<{ count: number }>(`activity/history?${new URLSearchParams({ group, key })}`, { method: "DELETE" }),
    onSuccess: (result) => {
      setPage(1)
      message.success(`已从调度列表移除 ${count(result.count)} 项`)
    },
    onError: (e) => void message.error(e.message),
    onSettled: refresh,
  })
  function stop(task: Task) {
    modal.confirm({
      title: task.state === "queued" ? "取消排队？" : "停止任务？",
      content: `${task.name}。已生成的日志和已有结果保留。`,
      okText: "确认停止",
      cancelText: "返回",
      okButtonProps: { danger: true },
      onOk: () => cancel.mutate(task),
    })
  }
  function clear() {
    if (!records) return
    const label = group === "success" ? "已完成" : "异常或取消"
    modal.confirm({
      title: `清理全部${label}任务？`,
      content: `将从调度列表中移除本组全部 ${count(total)} 项，包含其他分页。已保存的运行、日志、索引和产物保留。`,
      okText: "清理记录",
      cancelText: "保留",
      onOk: () => dismiss.mutate(records.key),
    })
  }
  function choose(task: Entry) {
    if (task.kind !== "inspection") return onOpen(task)
    if (!library.sources.some((s) => s.id === task.sourceId)) return void message.info("该数据源已移除。")
    onInspect(task.sourceId)
  }
  if (activity.error)
    return <Alert type="error" title={activity.error.message} action={<Button onClick={refresh}>重试</Button>} />
  if (!data) return <Spin />
  const queued = data.pending.filter((task) => task.state === "queued").length
  return (
    <div className="schedule">
      <Parallelism value={data.parallelism} />
      <div className="schedule-head">
        <h2>任务队列</h2>
        <span>
          使用名额 {data.pending.length - queued + (job?.inFlight ? 1 : 0)} / {data.parallelism}
        </span>
        <span>排队 {queued + (job && !job.inFlight && !job.paused ? 1 : 0)}</span>
        <button type="button" className="link" onClick={() => openSettings("system")}>
          系统资源
        </button>
        <span className="spacer" />
        <span className="context">自动刷新 · {dateTime(data.at)}</span>
        <Button size="small" icon={<RefreshCw size={14} />} onClick={() => void refresh()}>
          立即刷新
        </Button>
      </div>
      {batch.error && <Alert title={batch.error.message} type="error" />}
      {!job && batch.data && (
        <div className="context">
          上次索引 · {count(batch.data.completed)} / {count(batch.data.total)} 个文件 · 峰值并行{" "}
          {batch.data.peakWorkers}
        </div>
      )}
      {job && (
        <div className="schedule-index">
          <div className="schedule-head">
            <button type="button" className="link" onClick={() => onInspect(job.sourceId)}>
              分析索引 · {library.sources.find((s) => s.id === job.sourceId)?.name ?? job.sourceId.slice(0, 8)}
            </button>
            <span>
              {count(job.completed)} / {count(job.total)} 个文件
            </span>
            <span>
              正在读取 {job.inFlight} · 分配进程 {job.workers}
            </span>
            {job.reason && <span className="caution">{job.reason}</span>}
            <span className="spacer" />
            <InspectionControls job={job} />
          </div>
          <Progress size="small" percent={(100 * job.completed) / job.total} showInfo={false} />
          <div className="context">
            提交 {dateTime(job.startedAt)} · 峰值并行 {job.peakWorkers} · 失败 {job.failed} · 复用 {job.reused} ·{" "}
            {job.current ?? job.id.slice(0, 8)}
          </div>
        </div>
      )}
      {data.pending.map((task) => (
        <EntryRow key={task.id} task={task} onChoose={() => choose(task)} onStop={stop} busy={cancel.isPending} />
      ))}
      {!data.pending.length && !job && (
        <p className="context">暂无排队或运行中的任务。可以从电池目录建立分析索引，或从实验提交计算任务。</p>
      )}
      <Tabs
        activeKey={group}
        onChange={(key) => {
          setGroup(key as HistoryGroup)
          setPage(1)
        }}
        items={[
          { key: "success", label: `已完成 · ${records?.success ?? "…"}` },
          { key: "failure", label: `异常与取消 · ${records?.failure ?? "…"}` },
        ]}
        tabBarExtraContent={
          <Button size="small" icon={<Trash2 size={13} />} disabled={!total || dismiss.isPending} onClick={clear}>
            清理本组
          </Button>
        }
      />
      {history.error && <Alert type="error" title={history.error.message} />}
      {history.isPending ? (
        <Spin />
      ) : (
        !records?.items.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有这类调度记录" />
      )}
      {records?.items.map((task) => (
        <EntryRow key={task.id} task={task} onChoose={() => choose(task)} busy={false} />
      ))}
      {total > 30 && (
        <Pagination
          size="small"
          current={page}
          total={total}
          pageSize={30}
          showSizeChanger={false}
          onChange={setPage}
        />
      )}
    </div>
  )
}
