import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Empty, Modal, Select, Spin } from "antd"
import { useState } from "react"
import { evaluableAsset } from "../../../contracts/compute/onnx"
import { compareNames, dateTime } from "../../ui/format"
import { Evaluation, type EvaluationActions, type EvaluationSelection } from "./Evaluation"
import { modelsQuery, weightsQuery } from "./queries"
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
  const models = useQuery(modelsQuery)
  const sources = (trained.data ?? []).filter((run) => run.weights.length)
  const graphs = (models.data ?? []).filter(evaluableAsset)
  const groups = [
    {
      label: "训练权重",
      options: sources.map((run) => ({
        value: run.id,
        label: `${run.name} · ${run.config.model} · ${dateTime(run.createdAt)}`,
      })),
    },
    {
      label: "ONNX 模型",
      options: graphs.map((asset) => ({
        value: asset.id,
        label: `ONNX · ${asset.displayName} · ${dateTime(asset.createdAt)}`,
      })),
    },
  ].filter((group) => group.options.length)
  for (const group of groups) group.options.sort((a, b) => compareNames(a.label, b.label))
  const loading = trained.isLoading || models.isLoading
  const selected = id ?? (!loading && sources.length + graphs.length === 1 ? groups[0]?.options[0]?.value : undefined)
  const source = sources.find((run) => run.id === selected)
  const weight = source?.weights[0]
  const asset = graphs.find((item) => item.id === selected)
  const actions = { visible: true, evaluation, onEvaluationChange: setEvaluation, onBrowse, onExperiment }
  return (
    <Modal open title="新建评估实验" width={670} onCancel={onClose} footer={null}>
      {[trained, models].map(
        (query, index) =>
          query.error && (
            <Alert
              key={index === 0 ? "weights" : "models"}
              type="error"
              title={query.error.message}
              action={<Button onClick={() => void query.refetch()}>重试</Button>}
            />
          ),
      )}
      {!groups.length ? (
        loading ? (
          <Spin />
        ) : (
          !trained.error &&
          !models.error && (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无可评估的训练权重或 ONNX 模型">
              <Button onClick={onTraining}>前往实验</Button>
            </Empty>
          )
        )
      ) : (
        <>
          <div className="model-line">
            <label htmlFor="evaluation-model">评估模型</label>
            <Select
              id="evaluation-model"
              style={{ flex: 1, minWidth: 180 }}
              placeholder="选择训练权重或 ONNX 模型"
              showSearch={{ optionFilterProp: "label" }}
              loading={loading}
              value={selected}
              onChange={setId}
              options={groups}
            />
          </div>
          {!loading && id && !source && !asset && <Alert type="warning" title="所选模型已不可用，请重新选择。" />}
          {source && weight && <Evaluation key={source.id} {...actions} run={source} weight={weight} />}
          {asset && <Evaluation key={asset.id} {...actions} asset={asset} />}
        </>
      )}
    </Modal>
  )
}
