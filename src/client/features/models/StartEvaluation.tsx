import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Empty, Modal, Select, Spin } from "antd"
import { useState } from "react"
import { dateTime } from "../../ui/format"
import { Evaluation, type EvaluationActions, type EvaluationSelection } from "./Evaluation"
import { weightsQuery } from "./queries"
import "./models.css"

interface Props extends Pick<EvaluationActions, "onBrowse" | "onExperiment"> {
  split?: string
  weights?: string
  onClose: () => void
  onTraining: () => void
}

/** 从划分、实验或训练结果进入时沿用所选资源，输入校验和模板与模型库共用。 */
export default function StartEvaluation({ split, weights, onClose, onBrowse, onExperiment, onTraining }: Props) {
  const [evaluation, setEvaluation] = useState<EvaluationSelection>({ split: split ?? "" })
  const [id, setId] = useState(weights)
  const trained = useQuery(weightsQuery)
  const sources = (trained.data ?? []).filter((run) => run.weights.length)
  const source = id ? sources.find((run) => run.id === id) : sources.length === 1 ? sources[0] : undefined
  const weight = source?.weights[0]
  const { isLoading: loading, error } = trained
  const empty = !loading && !error && !sources.length
  return (
    <Modal open title="新建评估实验" width={670} onCancel={onClose} footer={null}>
      {error && (
        <Alert
          type="error"
          title={error.message}
          action={<Button onClick={() => void trained.refetch()}>重试</Button>}
        />
      )}
      {loading ? (
        <Spin />
      ) : error ? null : empty ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无可供评估的训练权重">
          <Button onClick={onTraining}>前往实验</Button>
        </Empty>
      ) : (
        <>
          <div className="model-line">
            <label htmlFor="evaluation-model">训练权重</label>
            <Select
              id="evaluation-model"
              style={{ flex: 1, minWidth: 180 }}
              placeholder="选择来源实验"
              showSearch={{ optionFilterProp: "label" }}
              value={source?.id}
              onChange={setId}
              options={sources.map((run) => ({
                value: run.id,
                label: `${run.name} · ${run.config.model} · ${dateTime(run.createdAt)}`,
              }))}
            />
          </div>
          {id && !source && !error && <Alert type="warning" title="所选模型已不可用，请重新选择。" />}
          {source && weight && (
            <Evaluation
              key={source.id}
              run={source}
              weight={weight}
              visible
              evaluation={evaluation}
              onEvaluationChange={setEvaluation}
              onBrowse={onBrowse}
              onExperiment={onExperiment}
            />
          )}
        </>
      )}
    </Modal>
  )
}
