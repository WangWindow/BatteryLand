import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Empty, Modal, Select, Spin } from "antd"
import { useState } from "react"
import { dateTime } from "../../ui/format"
import { Evaluation, type EvaluationActions, onnxInput, weightInput } from "./Evaluation"
import { modelsQuery, weightKey, weightsQuery } from "./queries"
import "./models.css"

interface Props extends Pick<EvaluationActions, "onBrowse" | "onExperiment"> {
  split?: string
  weights?: string
  onClose: () => void
  onModels: () => void
}

/** 从划分、实验或训练结果进入时沿用所选资源，输入校验和模板与模型库共用。 */
export default function StartEvaluation({ split, weights, onClose, onBrowse, onExperiment, onModels }: Props) {
  const [part, setPart] = useState(split ?? "")
  const [id, setId] = useState(weights ? weightKey(weights) : undefined)
  const trained = useQuery(weightsQuery)
  const models = useQuery(modelsQuery)
  const available = (models.data ?? []).filter((asset) => asset.state === "ready" && asset.manifest)
  const sources = (trained.data ?? []).filter((run) => run.weights.length)
  const model = available.find((asset) => asset.id === id)
  const source = sources.find((run) => weightKey(run.id) === id)
  const input = model?.manifest
    ? onnxInput(model, model.manifest)
    : source?.weights[0]
      ? weightInput(source, source.weights[0])
      : undefined
  const loading = trained.isLoading || models.isLoading
  const error = trained.error ?? models.error
  const empty = !loading && !available.length && !sources.length
  return (
    <Modal open title="新建评估实验" width={670} onCancel={onClose} footer={null}>
      {error && (
        <Alert
          type="error"
          title={error.message}
          action={<Button onClick={() => void (trained.error ? trained : models).refetch()}>重试</Button>}
        />
      )}
      {loading && !input ? (
        <Spin />
      ) : empty ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="请先完成训练，或导入可用的 ONNX 模型。">
          <Button onClick={onModels}>打开模型库</Button>
        </Empty>
      ) : (
        <>
          <div className="model-line">
            <label htmlFor="evaluation-model">模型</label>
            <Select
              id="evaluation-model"
              style={{ flex: 1, minWidth: 180 }}
              placeholder="选择训练权重或 ONNX 模型"
              showSearch={{ optionFilterProp: "label" }}
              value={input ? id : undefined}
              onChange={setId}
              options={[
                ...(sources.length
                  ? [
                      {
                        label: "训练权重",
                        options: sources.map((run) => ({
                          value: weightKey(run.id),
                          label: `${run.name} · ${run.config.model} · ${dateTime(run.createdAt)}`,
                        })),
                      },
                    ]
                  : []),
                ...(available.length
                  ? [
                      {
                        label: "ONNX 模型",
                        options: available.map((asset) => ({
                          value: asset.id,
                          label: `${asset.displayName} · ${dateTime(asset.createdAt)}`,
                        })),
                      },
                    ]
                  : []),
              ]}
            />
          </div>
          {id && !input && !loading && <Alert type="warning" title="所选模型已不可用，请重新选择。" />}
          {input && (
            <Evaluation
              key={id}
              {...input}
              visible
              predictionSplit={part}
              onPredictionSplit={setPart}
              onBrowse={onBrowse}
              onExperiment={onExperiment}
            />
          )}
        </>
      )}
    </Modal>
  )
}
