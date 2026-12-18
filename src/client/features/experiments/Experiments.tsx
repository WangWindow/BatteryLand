import { useQuery } from "@tanstack/react-query"
import { Alert, App, Button, ConfigProvider, Spin } from "antd"
import { ArrowLeft, Plus, Upload } from "lucide-react"
import { useRef, useState } from "react"
import { sourceMismatch, transferRunCount } from "../../../contracts/compute/transfer"
import { isOnnx, isWeightEvaluation } from "../../../contracts/http/experiments"
import { needsScale, sourceLabel } from "../../../contracts/http/weights"
import type { EditorTarget } from "../../editor/completions"
import { Clients } from "../federation/Clients"
import { type ClientSet, type Room, roomExperiment } from "../federation/room"
import { SimulationStatus } from "../federation/SimulationStatus"
import { weightKey } from "../models/queries"
import { Domains } from "../transfer/Domains"
import { StartTransfer } from "../transfer/StartTransfer"
import { DraftToolbar } from "./DraftToolbar"
import { createFrom } from "./document"
import { ExperimentList } from "./ExperimentList"
import { PartitionPicker } from "./PartitionPicker"
import { type ExperimentGroup, type ExperimentRequest, experimentGroups, experimentsQuery } from "./queries"
import { useDraft } from "./useDraft"
import { useExperimentInputs } from "./useExperimentInputs"
import { YamlEditor } from "./YamlEditor"
import "./experiments.css"

interface Props {
  dark: boolean
  visible: boolean
  start?: ExperimentRequest
  group: ExperimentGroup
  onGroup: (group: ExperimentGroup) => void
  onConsume: () => void
  onRun: (id: string) => void
  onModel: (id: string) => void
  onBrowse: (versionId?: string, splitId?: string) => void
}

export default function Experiments({
  dark,
  visible,
  start,
  group,
  onGroup,
  onConsume,
  onRun,
  onBrowse,
  onModel,
}: Props) {
  const [focus, setFocus] = useState<{ session: number; target: EditorTarget }>()
  const experiments = useQuery(experimentsQuery)
  const list = experiments.data ?? []
  const draft = useDraft(list, start, onGroup, onConsume, onRun)
  const locate = (target: EditorTarget) => setFocus({ session: draft.session, target })
  const target = focus?.session === draft.session ? focus.target : undefined
  const { item, config, busy, switchTo } = draft
  const inputs = useExperimentInputs(config, visible)
  const { first, part, asset, weightRun, participants, source, weights, transfer, loading, issue } = inputs
  const input = useRef<HTMLInputElement>(null)
  const { message } = App.useApp()
  const error = experiments.error ?? inputs.error
  const createRoom = (clients: ClientSet, room: Room) =>
    switchTo(createFrom(roomExperiment(clients, room), clients.parts))
  const fresh = () => {
    switchTo(
      createFrom(
        {
          version: first?.versionId ?? "",
          split: first?.id ?? "",
          name: first ? `${first.dataset} · EOL 基线` : "EOL 基线",
        },
        inputs.options,
      ),
    )
  }
  const importYaml = async (file: File) => {
    if (file.size > 65536) return message.error("配置文件过大。最多支持 16,384 个字符。")
    try {
      const yaml = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
      if (!yaml || yaml.length > 16384) throw new Error()
      switchTo({ name: file.name.replace(/\.(ya?ml|json)$/i, "").slice(0, 80), yaml })
    } catch {
      message.error("请导入非空的 UTF-8 配置，最多 16,384 个字符。")
    }
  }
  if (experiments.isLoading || (loading && !item))
    return (
      <div className="center">
        <Spin />
      </div>
    )
  return (
    <div className="page experiments-page">
      {error && (
        <Alert
          type="error"
          title={error.message}
          action={
            <Button
              onClick={() => {
                void experiments.refetch()
                inputs.retry()
              }}
            >
              重试
            </Button>
          }
        />
      )}
      <input
        ref={input}
        type="file"
        accept=".yaml,.yml,.json"
        hidden
        onChange={(e) => {
          const f = e.currentTarget.files?.[0]
          e.currentTarget.value = ""
          if (f) void importYaml(f)
        }}
      />
      {draft.pendingSwitch}
      <ConfigProvider componentDisabled={busy}>
        <div className="experiment-row experiment-heading">
          {item ? (
            <Button type="link" icon={<ArrowLeft size={15} />} onClick={() => switchTo()}>
              实验列表
            </Button>
          ) : (
            <h1>{experimentGroups[group]}</h1>
          )}
          <span className="spacer" />
          <Button
            className="sub-action"
            title="导入配置"
            icon={<Upload size={15} />}
            onClick={() => input.current?.click()}
          >
            <span className="action-label">导入配置</span>
          </Button>
          {!item && group === "federated" && (
            <>
              <Clients demo onRun={onRun} onBrowse={() => onBrowse()} onChange={createRoom} />
              <Clients onBrowse={() => onBrowse()} onChange={createRoom} />
            </>
          )}
          {!item && group !== "federated" && (
            <>
              <Button onClick={() => onModel("")}>模型评估</Button>
              <Clients onBrowse={() => onBrowse()} onChange={createRoom} />
              <StartTransfer
                onBrowse={() => onBrowse()}
                onStart={(version, split, name, yaml) =>
                  switchTo(createFrom({ version, split, name, yaml }, inputs.options))
                }
              />
              <Button icon={<Plus size={15} />} type="primary" onClick={fresh}>
                新建实验
              </Button>
            </>
          )}
        </div>
        {!item && group === "federated" && <SimulationStatus visible={visible} onRun={onRun} />}
        {!item ? (
          <ExperimentList key={group} list={list} group={group} draft={draft} onBrowse={onBrowse} onRun={onRun} />
        ) : (
          <>
            <DraftToolbar
              draft={draft}
              list={list}
              part={part}
              participants={participants}
              blocked={loading || !!error || !!issue}
              dark={dark}
              onRun={onRun}
            />
            {loading && (
              <span className="context" role="status">
                正在核对实验输入…
              </span>
            )}
            <PartitionPicker draft={draft} inputs={inputs} onBrowse={onBrowse} />
            {isOnnx(config) && (
              <div className="experiment-row partition-selection">
                <button type="button" className="link" onClick={() => onModel(config.model_asset_id)}>
                  {asset?.name ?? "ONNX 模型"}
                </button>
                <span className="context">
                  CPU 点预测{asset?.origin === "upload" && " · 请核对外部模型的训练数据与评估组是否独立"}
                </span>
              </div>
            )}
            {isWeightEvaluation(config) && (
              <div className="experiment-row partition-selection">
                <button type="button" className="link" onClick={() => onModel(weightKey(config.weight_run_id))}>
                  训练权重 {weightRun && sourceLabel(weightRun)} · {config.checkpoint}
                </button>
                <span className="context">{config.model} · 沿用原网络和标签缩放</span>
              </div>
            )}
            {transfer && source && weights && (
              <div className="experiment-row partition-selection">
                <button
                  type="button"
                  className="link"
                  onClick={() => (source.external ? onModel(weightKey(source.id)) : onRun(source.id))}
                >
                  源权重 {sourceLabel(source)} · {source.dataset}
                </button>
                <span className="context">
                  {source.external?.file ?? `${weights.name} · 第 ${weights.epoch} 轮`} · 共{" "}
                  {transferRunCount(transfer, source)} 次运行
                </span>
                {source.external && (
                  <p className="context">
                    {!source.external.origin && "请核对外部权重的训练集与目标域是否独立。"}
                    {needsScale(source) && "缺少缩放参数，仅微调并与从头训练比较。"}
                  </p>
                )}
                {!source.external && part && !part.overlap && !sourceMismatch(transfer, source) && (
                  <Domains dark={dark} config={transfer} source={source} target={part} />
                )}
              </div>
            )}
            <YamlEditor key={draft.session} draft={draft} inputs={inputs} dark={dark} target={target} locate={locate} />
          </>
        )}
      </ConfigProvider>
    </div>
  )
}
