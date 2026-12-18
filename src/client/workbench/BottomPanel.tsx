import { Button } from "antd"
import { ChevronDown } from "lucide-react"
import type { Task } from "../../contracts/http/system"
import { AsyncView } from "../ui/AsyncView"
import { feature } from "../ui/feature"
import { ProblemPanel } from "./ProblemPanel"

const LogPanel = feature(async () => ({ default: (await import("./LogPanel")).LogPanel }))
const TaskPanel = feature(async () => ({ default: (await import("./TaskPanel")).TaskPanel }))

export type Panel = "logs" | "tasks" | "problems"

interface Props {
  build: string
  tab: Panel
  onChange: (tab: Panel) => void
  onClose: () => void
  onOpen: (task: Task) => void
  onInspect: (sourceId: string) => void
  onRun: (id: string) => void
}

export default function BottomPanel({ build, tab, onChange, onClose, onOpen, onRun, onInspect }: Props) {
  return (
    <section className="log-panel" aria-label="底部面板">
      <nav aria-label="面板选择">
        <button type="button" className="panel-button" aria-pressed={tab === "logs"} onClick={() => onChange("logs")}>
          系统日志
        </button>
        <button type="button" className="panel-button" aria-pressed={tab === "tasks"} onClick={() => onChange("tasks")}>
          任务
        </button>
        <button
          type="button"
          className="panel-button"
          aria-pressed={tab === "problems"}
          onClick={() => onChange("problems")}
        >
          问题
        </button>
      </nav>
      {tab === "problems" ? (
        <ProblemPanel build={build} onOpen={onOpen} onLogs={() => onChange("logs")} />
      ) : (
        <AsyncView key={tab} label={tab === "logs" ? "系统日志" : "任务"}>
          {tab === "logs" ? <LogPanel onRun={onRun} /> : <TaskPanel onOpen={onOpen} onInspect={onInspect} />}
        </AsyncView>
      )}
      <div className="panel-close">
        <Button
          type="text"
          size="small"
          aria-label="收起面板"
          title="收起面板 (Ctrl+J)"
          icon={<ChevronDown size={15} />}
          onClick={onClose}
        />
      </div>
    </section>
  )
}
