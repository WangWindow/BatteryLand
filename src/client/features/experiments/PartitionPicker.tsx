import { Alert, Button, Select } from "antd"
import { partitionLabel } from "../../../contracts/http/datasets"
import { evaluationLabel, evaluationRole, isEvaluation } from "../../../contracts/http/experiments"
import { count } from "../../ui/format"
import { skippedHint } from "./eligibility"
import type { useDraft } from "./useDraft"
import type { useExperimentInputs } from "./useExperimentInputs"

interface Props {
  draft: ReturnType<typeof useDraft>
  inputs: ReturnType<typeof useExperimentInputs>
  onBrowse: (versionId?: string, splitId?: string) => void
}

export function PartitionPicker({ draft, inputs, onBrowse }: Props) {
  const { config, archived, busy, edit, problems } = draft
  const { transfer, part, issue, sampled } = inputs
  const inference = isEvaluation(config)
  const skipped =
    part && config && skippedHint(part, config.early_cycles, inference ? evaluationRole(config) : undefined)
  const window = issue?.trainingWindow
  return (
    <>
      <div className="experiment-row partition-selection">
        <span className="context binding-label">{transfer ? "目标划分" : "数据划分"}</span>
        {archived ? (
          part && <strong>{partitionLabel(part)}</strong>
        ) : (
          <Select
            aria-label="切换划分"
            className="experiment-picker"
            size="small"
            placeholder="选择已保存的划分"
            disabled={busy}
            value={part?.id}
            showSearch={{ optionFilterProp: "label" }}
            options={inputs.options.map((p) => ({ value: p.id, label: partitionLabel(p) }))}
            notFoundContent="没有可用划分"
            onChange={(id) => {
              const next = inputs.options.find((p) => p.id === id)
              if (next) draft.chooseSplit(next)
            }}
          />
        )}
        {part && config && (
          <span className="context">
            {inference
              ? `${evaluationLabel(config)}组 ${count(part.counts[evaluationRole(config)])} 块 · 有真值 ${count(part.counts[evaluationRole(config)] - part.unlabelled)} 块`
              : `${sampled ? `训练池 ${count(part.counts.train)} · 实际取样 ${count(sampled.training)}` : `训练 ${count(part.counts.train)}`} · 验证 ${count(part.counts.validation)} · 测试 ${count(part.counts.test)}`}
            {skipped && ` · ${skipped}`}
          </span>
        )}
        <button type="button" className="link" onClick={() => onBrowse(part?.versionId, part?.id)}>
          {part ? "查看成员" : "数据集与划分"}
        </button>
      </div>
      {issue && (
        <Alert
          type="warning"
          showIcon
          title={issue.message}
          action={
            issue.disableEarlyStop && !problems.length && !archived ? (
              <Button size="small" disabled={busy} onClick={draft.disableEarlyStop}>
                关闭提前停止
              </Button>
            ) : issue.useAll && !problems.length && !archived ? (
              <Button size="small" disabled={busy} onClick={draft.removeTrainingLimit}>
                使用全部 {issue.useAll} 块
              </Button>
            ) : window && !problems.length && !archived && !inference ? (
              <Button
                size="small"
                disabled={busy}
                title="仅调整当前草稿的观察窗口及关联参数"
                onClick={() =>
                  edit(
                    transfer
                      ? {
                          early_cycles: window,
                          source_cycles: transfer.source_cycles ?? transfer.early_cycles,
                        }
                      : { early_cycles: window },
                  )
                }
              >
                窗口改为 {window} 条
              </Button>
            ) : undefined
          }
        />
      )}
    </>
  )
}
