import { useMutation, useQueryClient } from "@tanstack/react-query"
import { App, Button } from "antd"
import { controlTrial, isControl, isTransfer, matchesControl, methodName } from "../../../contracts/compute/transfer"
import { partitionLabel } from "../../../contracts/http/datasets"
import { deviceName } from "../../../contracts/http/devices"
import { type Experiment, missingInputs } from "../../../contracts/http/experiments"
import { active, type Run, type RunDetail, type SeriesEntry } from "../../../contracts/http/runs"
import { type ControlMethod, type ControlRequest, controlMethods } from "../../../contracts/http/transfer"
import { request } from "../../api/http"
import { useEnvironmentCheck } from "../../ui/EnvironmentNotice"
import { stateNames } from "../runs/queries"

interface Props {
  run: RunDetail
  experiment: Experiment
  selected: string[]
  limit: number
  rows: SeriesEntry[]
  onOpen: (id: string) => void
  onCompare: (id: string) => void
}

export function Controls({ run, experiment, rows, selected, limit, onOpen, onCompare }: Props) {
  const { modal, message } = App.useApp()
  const cache = useQueryClient()
  const check = useEnvironmentCheck()
  const submit = useMutation({
    mutationFn: (input: ControlRequest) =>
      request<Run>(`runs/${run.id}/controls`, { method: "POST", body: JSON.stringify(input) }),
    onError: (e) => void message.error(e.message),
    onSuccess: (task) => {
      void message.success(`${task.trial ? methodName[task.trial.method] : task.name} · ${stateNames[task.state]}`)
    },
    onSettled: () =>
      Promise.all(["series", "experiments", "runs"].map((key) => cache.invalidateQueries({ queryKey: [key] }))),
  })
  const { trial, config } = run
  if (!trial || isControl(trial) || !isTransfer(config)) return null
  const start = async (method: ControlMethod, retryOf?: string) => {
    const runtime = await check.mutateAsync({ purpose: "training" })
    if (!runtime) return
    modal.confirm({
      title: `${retryOf ? "重新运行" : "运行"}「${methodName[method]}」对照？`,
      content: (
        <>
          <p>
            {experiment.name} · {partitionLabel(run)}
          </p>
          <p>
            {method === "direct"
              ? `仅在相同的 ${run.counts.test} 块测试电芯上评估源权重，不进行训练。`
              : `使用与微调相同的 ${trial.trainCount} 块训练电芯和种子 ${trial.seed ?? config.seed}，从头训练 ${config.epochs} 轮。`}
          </p>
          <p>
            {deviceName(config.device)} · {runtime.name}
          </p>
          {config.extensions && Object.keys(config.extensions).length > 0 && (
            <p className="caution">将以服务器账户的权限执行原实验绑定的 Python 组件，请确认信任其源码。</p>
          )}
          <p className="fine-print">将只读解析原实验的 PKL，请确认数据和权重来源可信。主实验结果会保留。</p>
        </>
      ),
      okText: method === "direct" ? "开始评估" : "开始训练",
      cancelText: "取消",
      onOk: () => submit.mutateAsync({ method, trusted: true, retryOf }),
    })
  }
  const missing = missingInputs(experiment)
  const allowed = run.state === "succeeded" && !experiment.running && !experiment.archived && !missing
  return (
    <section className="run-row transfer-controls" aria-label="可选对照">
      <span className="context">可选对照</span>
      {controlMethods.map((method) => {
        const target = controlTrial(trial, method, config.seed)
        const found = rows.findLast((r) => matchesControl(r.trial, target, config.seed))
        const name = methodName[method]
        if (found?.state === "succeeded" && found.testKey === run.testKey && run.state === "succeeded") {
          const checked = selected.includes(found.id)
          const full = !checked && selected.length >= limit
          return (
            <Button
              key={method}
              size="small"
              type={checked ? "primary" : "default"}
              aria-pressed={checked}
              disabled={full}
              title={full ? `最多同时选择 ${limit} 项对照` : undefined}
              onClick={() => onCompare(found.id)}
            >
              {checked ? "取消对比" : "对比"}
              {name}
            </Button>
          )
        }
        const retry = found && !active(found.state) && found.state !== "succeeded"
        return (
          <div key={method} className="run-row">
            {found && (
              <Button size="small" type="link" onClick={() => onOpen(found.id)}>
                {name} · {stateNames[found.state]}
              </Button>
            )}
            {allowed && (!found || retry) && (
              <Button
                size="small"
                disabled={check.isPending || submit.isPending}
                onClick={() => void start(method, found?.id)}
              >
                {retry ? "重试" : `运行${name}`}
              </Button>
            )}
          </div>
        )
      })}
      {!allowed && !missing && (
        <span className="context">{experiment.archived ? "还原后可添加对照" : "微调结束后可为成功的结果添加对照"}</span>
      )}
    </section>
  )
}
