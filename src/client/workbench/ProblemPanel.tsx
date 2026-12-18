import { App, Button } from "antd"
import { CircleAlert, Copy, ListX } from "lucide-react"
import { purposeNames } from "../../contracts/http/environments"
import type { Task } from "../../contracts/http/system"
import { dateTime } from "../ui/format"
import { clearProblems, useProblems } from "../ui/problems"
import { openPython, openSettings } from "./settingsLocation"
import "./problems.css"

export function ProblemButton({ active, onClick }: { active: boolean; onClick: () => void }) {
  const issues = useProblems()
  const label = `问题 (${issues.length})`
  return (
    <button
      type="button"
      className={issues.length ? "negative status-problem" : "status-problem"}
      aria-label={label}
      title={issues[0]?.message ?? "没有发现问题"}
      aria-pressed={active}
      onClick={onClick}
    >
      <CircleAlert />
      {issues.length}
    </button>
  )
}

interface Props {
  build: string
  onOpen: (task: Task) => void
  onLogs: () => void
}

export function ProblemPanel({ build, onOpen, onLogs }: Props) {
  const { message } = App.useApp()
  const issues = useProblems()
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      message.success("已复制问题详情")
    } catch {
      message.info("浏览器未允许复制，请在展开的详情中选择文本。")
    }
  }
  return (
    <>
      <div className="panel-actions">
        <div className="spacer" />
        <Button
          type="text"
          size="small"
          icon={<ListX size={14} />}
          onClick={clearProblems}
          disabled={!issues.length}
          title="清空当前标签的问题列表，保留运行记录和系统日志"
        >
          清空
        </Button>
      </div>
      <div className="problem-list">
        {issues.length === 0 && <div className="context">当前没有问题</div>}
        {issues.map(({ scope, message, details, count, key, at, task, purpose, environment }) => {
          const when = dateTime(task?.finishedAt ?? at)
          const text = [`BatteryLand ${build} · ${when} · ${scope}`, message, details].filter(Boolean).join("\n")
          return (
            <details key={key}>
              <summary>
                <CircleAlert size={14} className="negative" />
                <strong>{scope}</strong> · {message} {count > 1 && <span className="caution">× {count}</span>}
                <time className="context">{when}</time>
              </summary>
              <div className="problem-detail">
                {environment && (
                  <Button size="small" type="primary" onClick={() => openPython(environment)}>
                    检查 Python 环境
                  </Button>
                )}
                {purpose && (
                  <Button size="small" type="primary" onClick={() => openSettings(purpose)}>
                    配置{purposeNames[purpose]}环境
                  </Button>
                )}
                {task && (
                  <Button size="small" type="primary" onClick={() => onOpen(task)}>
                    查看
                    {task.kind === "study"
                      ? "域分析"
                      : task.kind === "weight"
                        ? "权重"
                        : task.kind === "model"
                          ? "模型"
                          : task.kind === "diagnose"
                            ? "诊断"
                            : "运行"}
                  </Button>
                )}
                <Button size="small" onClick={onLogs}>
                  系统日志
                </Button>
                <Button size="small" onClick={() => openSettings("service")}>
                  服务信息
                </Button>
                <Button size="small" icon={<Copy size={13} />} onClick={() => void copy(text)}>
                  复制详情
                </Button>
                <pre>{text}</pre>
              </div>
            </details>
          )
        })}
      </div>
    </>
  )
}
