import { Alert, Button, Select } from "antd"
import { evaluationLabel, evaluationRole, isEvaluation } from "../../../contracts/http/experiments"
import { count } from "../../ui/format"
import { windowHint } from "./eligibility"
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
  const example = issue?.example
  function label(p: NonNullable<typeof part>) {
    return `${p.dataset} · D${p.version} / S${p.split} ${p.splitName}`
  }
  return (
    <>
      <div className="experiment-row partition-selection">
        {archived ? (
          part && <strong>{label(part)}</strong>
        ) : (
          <Select
            aria-label="切换划分"
            className="experiment-picker"
            size="small"
            placeholder="选择已保存的划分"
            disabled={busy}
            value={part?.id}
            showSearch={{ optionFilterProp: "label" }}
            options={inputs.options.map((p) => ({ value: p.id, label: label(p) }))}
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
            {" · "}
            {windowHint(part)}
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
            example && !problems.length && !archived && !inference ? (
              <Button
                size="small"
                disabled={busy}
                title="将当前草稿改为快速开始示例的观察窗口，保存前可以继续编辑"
                onClick={() =>
                  edit(
                    transfer
                      ? {
                          early_cycles: example,
                          source_cycles: transfer.source_cycles ?? transfer.early_cycles,
                        }
                      : { early_cycles: example },
                  )
                }
              >
                使用示例值 {example} 条
              </Button>
            ) : undefined
          }
        />
      )}
    </>
  )
}
