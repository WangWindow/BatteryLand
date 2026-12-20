import { useQuery } from "@tanstack/react-query"
import { Cpu, LoaderCircle } from "lucide-react"
import { useEffect, useRef } from "react"
import { changingEnvironment } from "../../../contracts/http/environments"
import type { Task } from "../../../contracts/http/system"
import { reportProblem } from "../../ui/problems"
import { openPython } from "../../workbench/settingsLocation"
import { runningQuery, stateNames } from "./queries"

export function RunningStatus({ onOpen }: { onOpen: (item: Task) => void }) {
  const { data: status } = useQuery(runningQuery)
  const seen = useRef(new Set<string>())
  useEffect(() => {
    if (!status) return
    for (const task of status.failures.toReversed()) {
      if (seen.current.has(task.id)) continue
      const scope =
        task.kind === "run"
          ? "实验"
          : task.kind === "study"
            ? "域分析"
            : task.kind === "weight"
              ? "权重检查"
              : task.kind === "model"
                ? "模型处理"
                : "域诊断"
      reportProblem(scope, task.message, task.name, { task })
    }
    const ids = new Set(status.failures.map((task) => task.id))
    const op = status.installation
    if (op?.state === "failed") {
      if (!seen.current.has(op.id)) reportProblem("Python 环境", op.detail, op.title, { environment: op.environment })
      ids.add(op.id)
    }
    seen.current = ids
  }, [status])
  const data = status?.current
  const op = status?.installation
  return (
    <>
      {op && changingEnvironment(op) && (
        <button type="button" title={`${op.title} · ${op.detail}`} onClick={() => openPython(op.environment)}>
          <LoaderCircle className="spinning" /> Python · {op.state === "cancelling" ? "正在停止" : "环境更新中"}
        </button>
      )}
      {data && (
        <button type="button" title={data.name} onClick={() => onOpen(data)}>
          <Cpu />{" "}
          {data.kind === "run" ? (
            <span className="truncate" style={{ maxWidth: "min(24vw,220px)" }}>
              {data.name}
            </span>
          ) : data.kind === "study" ? (
            "域分析"
          ) : data.kind === "weight" ? (
            "权重"
          ) : data.kind === "diagnose" ? (
            "域诊断"
          ) : (
            "模型"
          )}{" "}
          · {data.state === "ready" ? "已完成" : stateNames[data.state]}
          {data.state === "training" && ` ${data.epoch}/${data.epochs}`}
          {data.count - data.queued > 1 && ` · 并行 ${data.count - data.queued}`}
          {data.queued > 0 && ` · 排队 ${data.queued}`}
        </button>
      )}
    </>
  )
}
