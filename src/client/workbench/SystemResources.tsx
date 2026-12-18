import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Progress, Spin, Switch } from "antd"
import { Cpu, Gpu, MemoryStick, RefreshCw } from "lucide-react"
import { useId, useState } from "react"
import { driverSummary, gpuName } from "../../contracts/http/devices"
import { activityQuery } from "../api/activity"
import { dateTime, size } from "../ui/format"
import { openSettings } from "./settingsLocation"

function Meter({ value, label }: { value: number | null; label: string }) {
  return (
    <div className="resource-meter">
      <div>
        <span>{label}</span>
        <strong>{value === null ? "—" : `${value.toFixed(1)}%`}</strong>
      </div>
      <Progress
        size="small"
        showInfo={false}
        percent={value ?? 0}
        strokeColor={value != null && value > 90 ? "var(--warning)" : "var(--accent)"}
      />
    </div>
  )
}

export function SystemResources() {
  const id = useId()
  const [live, setLive] = useState(true)
  const { data, error, isFetching, refetch } = useQuery({ ...activityQuery, refetchInterval: live ? 3000 : false })
  if (!data && !error) return <Spin />
  return (
    <>
      <div className="section-heading resource-refresh">
        <span className="context">{data && dateTime(data.at)} · 服务器</span>
        <label htmlFor={`${id}-refresh`}>
          <Switch id={`${id}-refresh`} aria-label="自动刷新" size="small" checked={live} onChange={setLive} /> 每 3
          秒刷新
        </label>
        <Button type="text" icon={<RefreshCw size={14} />} loading={isFetching} onClick={() => void refetch()}>
          刷新
        </Button>
      </div>
      {error && <Alert title={error.message} type="warning" />}
      {data && (
        <>
          <section className="hardware-summary">
            <div>
              <h2>
                <Cpu size={17} /> CPU · {data.logicalCpus} 逻辑核
              </h2>
              <span>{data.cpuModel}</span>
              <Meter label="处理器使用率" value={data.cpuUsage} />
              <div className="context">
                {[
                  data.load !== null && `1 分钟负载 ${data.load.toFixed(2)}`,
                  !data.coreUsage.length ? "系统未提供逐核计数" : data.cpuUsage === null && "等待下一次采样",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
            <div>
              <h2>
                <MemoryStick size={17} /> 系统内存
              </h2>
              <span>
                可用 {size(data.available)} / {size(data.total)}
              </span>
              <Meter label="已用内存" value={data.total ? 100 * (1 - data.available / data.total) : null} />
              <div className="context">BatteryLand 服务进程 {size(data.serverRss)}</div>
            </div>
          </section>
          {!!data.coreUsage.length && (
            <details className="logical-cores">
              <summary>各逻辑核使用率</summary>
              <div>
                {Array.from(data.coreUsage.entries(), ([i, usage]) => (
                  <span
                    key={`cpu-${i}`}
                    title={`CPU ${i} · ${usage ?? "—"}%`}
                    style={{
                      background: `color-mix(in srgb,var(--accent) ${Math.round((usage ?? 0) * 0.47 + 4)}%, var(--surface))`,
                    }}
                  >
                    {i} · {usage === null ? "—" : `${Math.round(usage)}%`}
                  </span>
                ))}
              </div>
            </details>
          )}
          <div className="section-heading gpu-heading">
            <h2>
              <Gpu size={17} /> NVIDIA 显卡 · {data.gpus.length}
            </h2>
            <span className="context">{driverSummary(data)}</span>
            <Button onClick={() => openSettings("training")}>PyTorch 环境</Button>
          </div>
          {data.issue && (
            <Alert
              showIcon
              type="warning"
              title={data.issue}
              description="训练、权重评估、特征诊断与模型转换需要 CUDA。电池数据、索引和 ONNX 推理仍可使用。"
            />
          )}
          <section className="hardware-summary">
            {data.gpus.map((gpu) => {
              const assigned = data.pending.find((t) => t.device === `cuda:${gpu.index}` && t.state !== "queued")
              return (
                <div key={gpu.index}>
                  <strong>{gpuName(gpu)}</strong>
                  <Meter label="GPU 使用率" value={gpu.utilization} />
                  <Meter label="已用显存" value={gpu.totalMiB ? 100 * (1 - gpu.freeMiB / gpu.totalMiB) : null} />
                  <div className="context">
                    可用 {size(gpu.freeMiB * 1024 ** 2)} / {size(gpu.totalMiB * 1024 ** 2)}
                  </div>
                  <div className={assigned ? "positive" : "context"}>
                    {assigned ? `任务 · ${assigned.name}` : "本工作台未分配任务"}
                  </div>
                </div>
              )
            })}
          </section>
          <div className="section-heading resource-footer">
            <span>
              并行上限 {data.parallelism} · 正在执行 {data.pending.filter((t) => t.state !== "queued").length} · 排队{" "}
              {data.pending.filter((t) => t.state === "queued").length}
            </span>
            <Button type="link" onClick={() => openSettings("python")}>
              管理 Python 环境
            </Button>
            <Button type="link" onClick={() => openSettings("scheduler")}>
              任务调度设置
            </Button>
          </div>
        </>
      )}
    </>
  )
}
