import { useMutation } from "@tanstack/react-query"
import { Button, Popover, Spin } from "antd"
import { ListChecks } from "lucide-react"
import { useState } from "react"
import type { ValidationSummary } from "../../../contracts/http/experiments"
import { request } from "../../api/http"
import type { EditorTarget } from "../../editor/completions"
import { count } from "../../ui/format"
import type { useDraft } from "./useDraft"
import type { useExperimentInputs } from "./useExperimentInputs"

interface Props {
  draft: ReturnType<typeof useDraft>
  inputs: ReturnType<typeof useExperimentInputs>
  locate: (target: EditorTarget) => void
}

export function Validation({ draft, inputs, locate }: Props) {
  const [open, setOpen] = useState(false)
  const { problems, item, componentPins, notes, config } = draft
  const check = useMutation({
    mutationFn: (body: string) => request<ValidationSummary>("experiments/validate", { method: "POST", body }),
  })
  if (!item) return null
  const body = JSON.stringify({ name: item.name, yaml: item.yaml, componentPins })
  const current = !problems.length && body === check.variables
  const report = current ? check.data : undefined
  const issue = inputs.issue?.message
  const validate = () => {
    if (problems.length) check.reset()
    else check.mutate(body)
  }
  return (
    <Popover
      placement="bottomRight"
      trigger="click"
      open={open}
      onOpenChange={(value) => {
        setOpen(value)
        if (value) validate()
      }}
      content={
        <div className="validation-report">
          <div className="experiment-row">
            <strong>实验配置校验</strong>
            <span className="spacer" />
            <Button size="small" disabled={check.isPending} onClick={validate}>
              重新校验
            </Button>
          </div>
          {report && (
            <>
              <p className="positive">组件、数据划分和输入约束通过校验</p>
              <p>
                计划运行 {report.runs} 次{report.clients ? ` · ${report.clients} 个客户端` : ""}，各次运行合计涉及
              </p>
              <div className="experiment-row">
                <span>训练 {count(report.counts.train)}</span>
                <span>验证 {count(report.counts.validation)}</span>
                <span>测试 {count(report.counts.test)}</span>
              </div>
              {!!report.unlabelled && (
                <p className="caution">{count(report.unlabelled)} 块电池没有有效标签，只提供预测。</p>
              )}
              {!!report.short && (
                <p className="caution">
                  {count(report.short)} 块电芯的记录少于观察窗口 {config?.early_cycles} 条，平台会为缺失的循环补零。
                </p>
              )}
              {!!report.skipped && (
                <p className="caution">
                  {count(report.skipped)} 块电芯的 EOL 不超过观察窗口 {config?.early_cycles}{" "}
                  条，无法提供完整的观察窗口，不参与本次实验
                  {report.skippedExamples.length
                    ? `：${report.skippedExamples.join("、")}${report.skipped > 5 ? " 等" : ""}`
                    : ""}
                  。{report.skippedWindow ? `要让它们参与，请把观察窗口缩短至 1–${report.skippedWindow} 条。` : ""}
                </p>
              )}
              {!!(report.counts.test || report.counts.validation) && (
                <p className="context">
                  评估签名 <code title={report.signature}>{report.signature.slice(0, 16)}…</code>
                </p>
              )}
            </>
          )}
          {current && check.error && <p className="negative">{check.error.message}</p>}
          {current && check.isPending && (
            <p>
              <Spin size="small" /> 正在核对实验输入…
            </p>
          )}
          {!current && !problems.length && <p>配置已变化，请重新校验。</p>}
          {issue && issue !== check.error?.message && <p className="caution">{issue}</p>}
          {/* 服务端的校验结果列出了实际参与的电芯时，不再重复编辑器的同类提示 */}
          {inputs.caution && !(report?.skipped || report?.short) && <p className="caution">{inputs.caution}</p>}
          {[...problems, ...notes].map(({ line, column, message }, i) => (
            <button
              key={`${line}:${column}${message}`}
              type="button"
              className={i < problems.length ? "negative" : "caution"}
              onClick={() => {
                setOpen(false)
                locate({ line, column })
              }}
            >
              第 {line} 行 · {message}
            </button>
          ))}
          <p className="context">校验使用当前索引与已登记模型，不保存草稿、不执行脚本。实际提交时会再次核对。</p>
        </div>
      }
    >
      <Button size="small" type="text" icon={<ListChecks size={15} />} disabled={draft.registry.isPending}>
        校验配置
      </Button>
    </Popover>
  )
}
