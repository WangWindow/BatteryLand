import { useQuery } from "@tanstack/react-query"
import { Button, Checkbox } from "antd"
import { Cpu, Database, Gpu, HardDrive, MemoryStick, RefreshCw } from "lucide-react"
import { useState } from "react"
import { deviceName, gpuName } from "../../contracts/http/devices"
import type { Activity, Task } from "../../contracts/http/system"
import { activityQuery } from "../api/activity"
import { inspectionQuery } from "../features/data/queries"
import { stateNames } from "../features/runs/queries"
import { count, dateTime, gpuMemory, size } from "../ui/format"
import { openSettings } from "./settingsLocation"

function Resources({ info }: { info: Activity }) {
  const { total, available, disk, workDisk, serverRss, load, logicalCpus } = info
  return (
    <div className="system-resources context">
      <span title="主机最近 1 分钟平均负载，非 CPU 使用百分比">
        <Cpu /> {logicalCpus} 逻辑核{load !== null && ` · 1 分钟负载 ${load.toFixed(2)}`}
      </span>
      <span title="主机可用内存与总内存">
        <MemoryStick /> 内存可用 {size(available)} / {size(total)}
      </span>
      <span title="工作台服务进程的常驻内存，不含单独运行的计算进程">
        <Database /> 服务 {size(serverRss)}
      </span>
      <span
        className={disk !== null && disk < 1024 ** 3 ? "caution" : ""}
        title={info.sharedVolume ? "持久目录与计算目录共用可用空间" : "持久目录所在的磁盘"}
      >
        <HardDrive /> {info.sharedVolume ? "磁盘可用" : "持久目录可用"} {disk === null ? "未知" : size(disk)}
      </span>
      {!info.sharedVolume && workDisk !== undefined && (
        <span
          className={workDisk !== null && workDisk < 1024 ** 3 ? "caution" : ""}
          title="计算环境、信号与特征缓存、任务临时文件所在的磁盘"
        >
          <HardDrive /> 计算目录可用 {workDisk === null ? "未知" : size(workDisk)}
        </span>
      )}
      {info.gpus.map((gpu) => (
        <span key={gpu.index} title={gpuName(gpu)}>
          <Gpu /> CUDA {gpu.index} · {gpuMemory(gpu)}
        </span>
      ))}
      {info.issue && <span className="caution">{info.issue}</span>}
    </div>
  )
}

const kind: Record<Task["kind"], string> = {
  study: "域分析",
  run: "运行",
  model: "模型",
  weight: "权重",
  diagnose: "诊断",
}
function Row({ task, onOpen }: { task: Task; onOpen: (task: Task) => void }) {
  const { state, number, name, message, createdAt, finishedAt } = task
  const status = state === "ready" ? "已完成" : stateNames[state]
  const tone =
    state === "ready" || state === "succeeded"
      ? "positive"
      : state === "failed"
        ? "negative"
        : finishedAt === null
          ? "link"
          : "caution"
  return (
    <button
      type="button"
      className="task-row"
      onClick={() => onOpen(task)}
      title={`${name}\n${message}\n提交 ${dateTime(createdAt)}${finishedAt !== null ? ` · 结束 ${dateTime(finishedAt)}` : ""}`}
    >
      <span className="context">{number ? `R${number}` : kind[task.kind]}</span>
      <span className="truncate">{name}</span>
      <span className={tone}>
        {status}
        {state === "training" && ` ${task.epoch}/${task.epochs}`}
      </span>
      <span className="context truncate">
        {deviceName(task.device)} · {message}
      </span>
      <time className="context">{dateTime(finishedAt ?? createdAt).slice(5)}</time>
    </button>
  )
}

export function TaskPanel({ onOpen, onInspect }: { onOpen: (task: Task) => void; onInspect: (id: string) => void }) {
  const { data: index } = useQuery(inspectionQuery)
  const inspection = index && !index.finishedAt ? index : undefined
  const [recent, setRecent] = useState(true)
  const { data, error, isLoading, refetch } = useQuery({
    ...activityQuery,
    refetchInterval: (q) => (q.state.data?.pending.length ? 1500 : 3500),
    staleTime: 0,
  })
  return (
    <>
      <div className="panel-actions">
        {data && (
          <span className="context desktop">
            进行中 {count(data.pending.filter((t) => t.state !== "queued").length + (inspection?.inFlight ? 1 : 0))} /{" "}
            {data.parallelism} · 排队{" "}
            {count(
              data.pending.filter((t) => t.state === "queued").length +
                (inspection && !inspection.paused && !inspection.inFlight ? 1 : 0),
            )}
          </span>
        )}
        <div className="spacer" />
        <Button size="small" type="link" onClick={() => openSettings("tasks")}>
          任务调度
        </Button>
        <Checkbox checked={recent} onChange={(e) => setRecent(e.target.checked)}>
          最近结束
        </Checkbox>
        <Button
          size="small"
          type="text"
          aria-label="刷新任务"
          title="刷新任务"
          icon={<RefreshCw size={13} />}
          onClick={() => void refetch()}
        />
      </div>
      <div className="task-list">
        {error && <p className="negative">{error.message}</p>}
        {isLoading && <span className="context">正在读取任务…</span>}
        {data && (
          <>
            <Resources info={data} />
            {inspection && (
              <button
                type="button"
                className="task-row"
                onClick={() => onInspect(inspection.sourceId)}
                title={inspection.current ?? "查看文件目录"}
              >
                <span className="context">索引</span>
                <span className="truncate">
                  建立分析索引 · {count(inspection.completed)} / {count(inspection.total)}
                </span>
                <span className="link">
                  {inspection.state === "stopping"
                    ? "正在停止"
                    : inspection.paused
                      ? "已暂停"
                      : inspection.inFlight
                        ? `并行 ${inspection.inFlight}`
                        : "等待调度"}
                </span>
                <span className="context truncate">{inspection.reason ?? inspection.current ?? "准备中"}</span>
              </button>
            )}
            {data.pending.map((t) => (
              <Row key={t.id} task={t} onOpen={onOpen} />
            ))}
            {!inspection && !data.pending.length && (!recent || !data.recent.length) && (
              <div className="context">当前没有执行或排队的计算任务。</div>
            )}
            {recent && !!data.recent.length && (
              <>
                <div className="context task-heading">最近结束 · {data.recent.length} 项</div>
                <div className="tree-branch">
                  {data.recent.map((t) => (
                    <Row key={t.id} task={t} onOpen={onOpen} />
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </>
  )
}
