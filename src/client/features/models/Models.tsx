import { Alert, Button, Empty, Select, Spin } from "antd"
import { RefreshCw } from "lucide-react"
import { type Dispatch, type SetStateAction, useEffect } from "react"
import { count, dateTime } from "../../ui/format"
import { useResourceSidebar } from "../../workbench/navigation"
import type { EvaluationActions } from "./Evaluation"
import { ExportList } from "./ExportList"
import { ImportModel } from "./ImportModel"
import { groupDetail, groupSearch, selectedGroup, useModelLibrary } from "./library"
import { weightKey } from "./queries"
import { Weights } from "./Weights"
import "./models.css"

interface Props extends Pick<EvaluationActions, "visible" | "onExperiment" | "onBrowse"> {
  dark: boolean
  id: string
  onSelect: Dispatch<SetStateAction<string>>
  onEvaluate: (model: string) => void
  onRun: (id: string) => void
  onTraining: () => void
}

export default function Models({ visible, id, onSelect, onTraining, ...actions }: Props) {
  const sidebar = useResourceSidebar()
  const { groups, weights, models, loading } = useModelLibrary(visible)
  const group = selectedGroup(groups, id)
  const first = group?.assets[0]
  const initial = !id || id === weightKey("") || id === "onnx"
  const active = id === "onnx" && first ? first.id : group?.id
  useEffect(() => {
    if (visible && initial && !loading && active) onSelect(active)
  }, [active, initial, loading, visible, onSelect])

  return (
    <div className="page models-page">
      <div className="page-heading">
        <h1>模型库</h1>
        {!sidebar && groups.length > 0 && (
          <Select
            className="model-picker"
            aria-label="选择模型"
            showSearch={{ optionFilterProp: ["label", "search"] }}
            placeholder="选择模型"
            value={group?.id}
            onChange={(key: string) => onSelect(key)}
            options={groups.map((entry) => ({
              value: entry.id,
              label: `${entry.name} · ${groupDetail(entry)}`,
              search: groupSearch(entry),
            }))}
          />
        )}
        <span className="spacer" />
        {weights.data && <span className="context">训练权重 {count(weights.data.length)}</span>}
        {models.data && <span className="context">ONNX {count(models.data.length)}</span>}
        <ImportModel onSelect={onSelect} />
        {!sidebar && (
          <Button
            aria-label="刷新模型"
            icon={<RefreshCw size={15} />}
            loading={weights.isFetching || models.isFetching}
            onClick={() => {
              void models.refetch()
              void weights.refetch()
            }}
          />
        )}
      </div>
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
      {loading && (initial || !group?.run) ? (
        <div className="center">
          <Spin />
        </div>
      ) : group ? (
        <article className="model-detail" key={group.id}>
          {group.run ? (
            <Weights run={group.run} onSelect={onSelect} {...actions} />
          ) : (
            <div className="model-line">
              <h2>{group.name}</h2>
              <span className="context">
                {first?.origin === "upload" ? "导入的 ONNX" : "来源权重不可用"} · {dateTime(group.createdAt)}
              </span>
              {first?.sourceId && (
                <Button type="link" onClick={() => first.sourceId && actions.onRun(first.sourceId)}>
                  查看来源实验
                </Button>
              )}
            </div>
          )}
          {group.assets.length > 0 && (
            <>
              {first?.origin === "export" && <h2>导出记录 · {count(group.assets.length)}</h2>}
              <ExportList
                assets={group.assets}
                federated={!!group.run?.clients?.length || !!group.run?.imported?.federated}
                dark={actions.dark}
                selected={id}
                onSelect={(asset) => onSelect(asset || group.id)}
                onEvaluate={actions.onEvaluate}
                onRemoved={(asset) =>
                  onSelect((current) =>
                    current === asset ? (group.run || group.assets.length > 1 ? group.id : "") : current,
                  )
                }
              />
            </>
          )}
        </article>
      ) : (
        !weights.error &&
        !models.error && (
          <Empty description={groups.length ? "所选模型已不可用，请重新选择" : "暂无模型"}>
            {groups.length ? (
              <Button onClick={() => onSelect("")}>查看可用模型</Button>
            ) : (
              <Button onClick={onTraining}>前往实验</Button>
            )}
          </Empty>
        )
      )}
    </div>
  )
}
