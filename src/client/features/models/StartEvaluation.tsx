import { Alert, Button, Empty, Modal, Select, Spin } from "antd"
import { useState } from "react"
import { evaluableAsset } from "../../../contracts/compute/onnx"
import { dateTime } from "../../ui/format"
import { Evaluation, type EvaluationActions, type EvaluationSelection } from "./Evaluation"
import { assetLabel, useModelLibrary } from "./library"
import "./models.css"

interface Props extends Pick<EvaluationActions, "onBrowse" | "onExperiment"> {
  split?: string
  model?: string
  onClose: () => void
  onTraining: () => void
}

/** 从划分、实验或训练结果进入时沿用所选资源，输入校验和模板与模型库共用。 */
export default function StartEvaluation({ split, model, onClose, onBrowse, onExperiment, onTraining }: Props) {
  const [evaluation, setEvaluation] = useState<EvaluationSelection>({ split: split ?? "" })
  const [id, setId] = useState(model)
  const { groups, weights, models, loading } = useModelLibrary()
  const options = groups.flatMap((group) => {
    const variants = group.assets.filter(evaluableAsset).map((asset) => ({
      value: asset.id,
      title: `${group.name} · ONNX · ${assetLabel(asset)}`,
      label: `ONNX · ${assetLabel(asset)} · ${dateTime(asset.createdAt)}`,
    }))
    if (group.run?.weights.length) {
      variants.unshift({
        value: group.id,
        title: `${group.name} · 训练权重 · ${group.run.config.model}`,
        label: `训练权重 · ${group.run.config.model}`,
      })
    }
    return variants.length
      ? [{ key: group.id, label: `${group.name} · ${dateTime(group.createdAt)}`, options: variants }]
      : []
  })
  const only = options.length === 1 && options[0]?.options.length === 1
  const selected = id ?? (!loading && only ? options[0]?.options[0]?.value : undefined)
  const source = groups.find((group) => group.id === selected)?.run
  const weight = source?.weights[0]
  const graph = models.data?.find((item) => item.id === selected)
  const asset = graph && evaluableAsset(graph) ? graph : undefined
  const actions = { visible: true, evaluation, onEvaluationChange: setEvaluation, onBrowse, onExperiment }
  return (
    <Modal open title="新建评估实验" width={670} onCancel={onClose} footer={null}>
      {[weights, models].map(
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
      {!options.length ? (
        loading ? (
          <Spin />
        ) : (
          !weights.error &&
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
              showSearch={{ optionFilterProp: ["label", "title"] }}
              loading={loading}
              value={weight || asset ? selected : undefined}
              onChange={setId}
              options={options}
              optionLabelProp="title"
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
