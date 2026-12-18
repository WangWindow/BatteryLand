import { useQuery } from "@tanstack/react-query"
import { App, Button, Pagination, Progress, Spin } from "antd"
import { Cpu, RefreshCw } from "lucide-react"
import { useState } from "react"
import { aggregation, clientLabel, isFederated } from "../../../contracts/compute/federation"
import { deviceWarning } from "../../../contracts/http/devices"
import { active } from "../../../contracts/http/runs"
import { environmentQuery, preparationMessage, usePrepareEnvironment } from "../../api/environment"
import { openSettings } from "../../workbench/settingsLocation"
import { Cancel } from "../runs/Cancel"
import { queueQuery, stateNames } from "../runs/queries"

interface Props {
  visible: boolean
  onRun: (id: string) => void
}

export function SimulationStatus({ visible, onRun }: Props) {
  const [page, setPage] = useState(1)
  const { message } = App.useApp()
  const rooms = useQuery({ ...queueQuery(page, "", { federated: true }), enabled: visible })
  const training = useQuery({ ...environmentQuery("training"), enabled: visible })
  const prepare = usePrepareEnvironment("training")
  const status = training.data
  const devices = status && "gpus" in status ? status : undefined
  const hardware = deviceWarning("auto", devices)
  const missing = status?.state === "ready" && !status.versions?.flower
  const error =
    hardware ||
    rooms.error?.message ||
    training.error?.message ||
    status?.failure ||
    (missing && "训练环境缺少 Flower。请在推荐依赖中勾选“Flower 联邦模拟”。")
  const preparing = status?.state === "preparing" || prepare.isPending
  const state =
    status?.state === "ready" && !error
      ? "已就绪"
      : preparing && status
        ? preparationMessage(status)
        : error
          ? "需要处理"
          : "尚未检查"
  const latest = rooms.data?.runs ?? []
  const running = latest.filter((r) => active(r.state))
  const [showHistory, expand] = useState(false)
  const items = showHistory ? latest : running
  return (
    <section className="simulation" aria-label="本机联邦聚合">
      <div className="experiment-row">
        <Cpu size={17} />
        <h2>Flower 联邦模拟</h2>
        {!!status?.versions?.flower && <span className="context">v{status.versions.flower}</span>}
        <span className={error ? "caution" : status?.state === "ready" ? "positive" : "context"}>{state}</span>
        {devices && <span>{devices.gpus.length} 张可见 GPU</span>}
        <span className="spacer" />
        {training.isLoading ? (
          <Spin size="small" />
        ) : (
          <Button
            size="small"
            loading={preparing}
            disabled={!!error && !status}
            onClick={() =>
              !status?.installed || hardware || missing
                ? openSettings("training")
                : prepare.mutate(undefined, { onError: (e) => void message.error(e.message) })
            }
          >
            {status?.installed && !hardware && !missing ? "检查训练环境" : "配置训练环境"}
          </Button>
        )}
        <Button
          size="small"
          aria-label="刷新聚合状态"
          icon={<RefreshCw size={14} />}
          onClick={() => {
            void rooms.refetch()
            void training.refetch()
          }}
        />
      </div>
      {error && <p className="caution">{error}</p>}
      <p className="fine-print">
        每次运行独立启动本机聚合进程，结束后自动退出。先选择客户端划分，再提交模拟。两份划分即可运行双客户端演示。
      </p>
      <div className="experiment-row">
        <strong>{running.length ? `${running.length} 个模拟正在排队或运行` : "暂无活动模拟"}</strong>
        {!!rooms.data?.total && (
          <button
            type="button"
            className="link"
            onClick={() => {
              setPage(1)
              expand(!showHistory)
            }}
          >
            {showHistory ? "收起历史" : `全部模拟 (${rooms.data.total})`}
          </button>
        )}
      </div>
      {items.map((run) => {
        const { config } = run
        if (!isFederated(config)) return null
        return (
          <div key={run.id} className="simulation-row">
            <div className="experiment-row">
              <button type="button" className="link" onClick={() => onRun(run.id)}>
                R{run.number} · {run.name}
              </button>
              <span>{stateNames[run.state]}</span>
              <span className="context">
                {aggregation(config)} · {run.clients.length} 个客户端 · 聚合 {run.epoch}/{config.epochs} 轮 · 本地{" "}
                {config.local_epochs} 轮
              </span>
              <span className="spacer" />
              {active(run.state) && <Cancel run={run} />}
            </div>
            {active(run.state) && (
              <Progress size="small" showInfo={false} percent={(100 * run.epoch) / config.epochs} />
            )}
            <div className="experiment-row context">
              {run.clients.map((p, i) => (
                <span key={p.splitId}>
                  {clientLabel(config, i)} · {p.dataset} D{p.version}/S{p.split}
                </span>
              ))}
            </div>
            {run.message && <span className={run.state === "failed" ? "negative" : "context"}>{run.message}</span>}
          </div>
        )
      })}
      {showHistory && (
        <Pagination
          size="small"
          hideOnSinglePage
          showSizeChanger={false}
          pageSize={50}
          current={page}
          total={rooms.data?.total}
          onChange={setPage}
        />
      )}
    </section>
  )
}
