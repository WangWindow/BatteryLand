import { useQuery } from "@tanstack/react-query"
import { Alert, App, Button, ConfigProvider, Segmented, Select, Spin } from "antd"
import { Plus } from "lucide-react"
import { useMemo, useState } from "react"
import { type Experiment, numberFields } from "../../../contracts/http/experiments"
import type { EditorTarget } from "../../editor/completions"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { DraftToolbar } from "../experiments/DraftToolbar"
import { ExperimentList } from "../experiments/ExperimentList"
import { ImportYaml } from "../experiments/ImportYaml"
import { type ExperimentRequest, experimentsQuery } from "../experiments/queries"
import { useDraft } from "../experiments/useDraft"
import { useExperimentInputs } from "../experiments/useExperimentInputs"
import { Validation } from "../experiments/Validation"
import { YamlEditor } from "../experiments/YamlEditor"
import { type Change, updateYaml } from "../experiments/yaml"
import type { PreviewEstimate } from "../results/Results"
import { Clients } from "./Clients"
import { FlowerEnvironment, useFlower } from "./FlowerEnvironment"
import { simulationModels } from "./models"
import { newSimulation, simulationPlan } from "./plan"
import { Settings } from "./Settings"
import "../experiments/experiments.css"
import "./federation.css"

const ExperimentResults = feature(() => import("../runs/ExperimentResults"))

interface Props {
  onPreview: PreviewEstimate
  dark: boolean
  visible: boolean
  start?: ExperimentRequest
  onConsume: () => void
  onSelect: (id: string) => void
  onRun: (id: string) => void
  onModel: (id: string) => void
  onEvaluate: (weights?: string) => void
  onBrowse: (version?: string, split?: string) => void
}

function Summary({ item }: { item: Experiment }) {
  const plan = useMemo(() => simulationPlan(item.yaml), [item.yaml])
  if (!plan) return <span className="context">查看原始配置</span>
  return (
    <>
      {plan.strategy} · {plan.clients.length} 个客户端
      <small>
        全局 {plan.rounds} 轮 · 每轮本地 {plan.epochs} 轮
      </small>
    </>
  )
}

export default function Federation({
  dark,
  visible,
  start,
  onConsume,
  onSelect,
  onRun,
  onBrowse,
  onPreview,
  onModel,
  onEvaluate,
}: Props) {
  const [archived, setArchived] = useState(false)
  const [selectedModel, setModel] = useState<string>()
  const [editor, setEditor] = useState<{ session: number; target?: EditorTarget }>()
  const experiments = useQuery(experimentsQuery)
  const list = experiments.data?.filter((e) => e.kind === "federated") ?? []
  const draft = useDraft(
    list,
    experiments.data && start,
    (group) => setArchived(group === "archived"),
    onConsume,
    onSelect,
    true,
  )
  const { registry } = draft
  const models = useMemo(() => (registry.data ? simulationModels(registry.data) : []), [registry.data])
  const first = models.find((option) => !option.disabled)
  const model = selectedModel ? models.find((option) => option.value === selectedModel) : first
  const { message } = App.useApp()
  const { item, config, busy, switchTo, session } = draft
  const plan = useMemo(() => simulationPlan(item?.yaml ?? ""), [item?.yaml])
  const cycles = plan?.cutoff
  const cutoff =
    cycles &&
    Number.isInteger(cycles) &&
    cycles >= numberFields.early_cycles.min &&
    cycles <= numberFields.early_cycles.max
      ? cycles
      : undefined
  const inputs = useExperimentInputs(config, visible && !!item, draft.registry.data, cutoff)
  const runtime = useFlower(visible && !draft.result)
  const yaml = editor?.session === session || !plan
  const locate = (target: EditorTarget) => setEditor({ session, target })
  const patch = (...changes: Change[]) => {
    if (!item || busy || draft.archived) return
    try {
      draft.update({ yaml: updateYaml(item.yaml, () => changes) })
    } catch (error) {
      message.error((error as Error).message)
    }
  }
  const error = experiments.error ?? (item ? inputs.error : registry.error)
  // Empty client rows have their own prompts. Keep missing model parameters visible from the first edit.
  const problem = draft.problems.find(
    (p) => !plan?.clients.some((c, i) => !c.dataset.trim() && p.path === `mate.federation.clients.${i}`),
  )
  const disabled = busy || draft.archived
  const issue = inputs.issue?.message
  if (draft.result)
    return (
      <AsyncView label="实验详情">
        <ExperimentResults
          key={draft.session}
          draft={draft}
          experiment={draft.result}
          dark={dark}
          visible={visible}
          onModel={onModel}
          onEvaluate={onEvaluate}
          onBrowse={onBrowse}
          onRun={onRun}
          onPreview={onPreview}
        />
      </AsyncView>
    )
  if (experiments.isLoading)
    return (
      <div className="center">
        <Spin />
      </div>
    )
  return (
    <div className="page experiments-page federation-page">
      {error && (
        <Alert
          type="error"
          title={error.message}
          action={
            <Button
              onClick={() => {
                void experiments.refetch()
                if (registry.error) void registry.refetch()
                inputs.retry()
              }}
            >
              重试
            </Button>
          }
        />
      )}
      {draft.pendingSwitch}
      <ConfigProvider componentDisabled={busy}>
        {!item ? (
          <>
            <div className="experiment-row experiment-heading">
              <h1>联邦学习</h1>
              <FlowerEnvironment status={runtime} />
              <span className="spacer" />
              <ImportYaml onOpen={switchTo} />
              <Select
                className="simulation-model"
                aria-label="本地模型"
                prefix={<span className="context">本地模型</span>}
                placeholder="请选择"
                loading={registry.isFetching}
                disabled={registry.isPending || !!registry.error || !models.length}
                showSearch
                value={model?.value}
                options={models}
                popupMatchSelectWidth={false}
                optionRender={({ data }) => (
                  <div className="simulation-option">
                    <span>
                      {data.label}
                      {data.setup?.model.origin === "uploaded" && <small> · 上传</small>}
                    </span>
                    {data.issue && <small>{data.issue}</small>}
                  </div>
                )}
                onChange={setModel}
              />
              <Button
                type="primary"
                icon={<Plus size={15} />}
                disabled={!model?.setup || !!registry.error}
                onClick={() => model?.setup && draft.create(newSimulation(model.setup))}
              >
                新建模拟
              </Button>
            </div>
            {registry.data && !registry.error && !model?.setup && (
              <Alert
                type="warning"
                title={
                  model?.issue ??
                  (first ? "所选模型已不可用，请重新选择。" : (models[0]?.issue ?? "请在组件库启用可训练的模型。"))
                }
              />
            )}
            <div className="experiment-row simulation-tabs">
              <Segmented
                aria-label="联邦方案范围"
                value={archived ? "已归档" : "模拟方案"}
                options={["模拟方案", "已归档"]}
                onChange={(value) => switchTo(undefined, value === "已归档" ? "archived" : "all")}
              />
              <span className="context">单机模拟 · 每轮全部客户端参与</span>
            </div>
            <ExperimentList
              key={String(archived)}
              draft={draft}
              list={list}
              group={archived ? "archived" : "all"}
              simulation={(e) => <Summary item={e} />}
              onBrowse={onBrowse}
            />
          </>
        ) : (
          <>
            <DraftToolbar
              backLabel="返回模拟列表"
              draft={draft}
              list={list}
              part={inputs.part}
              blocked={!!error || !!issue || inputs.loading || !runtime.ready}
              dark={dark}
            />
            <div className="experiment-row simulation-tabs">
              <Segmented
                aria-label="联邦配置视图"
                value={yaml ? "配置 YAML" : "模拟设置"}
                options={[{ label: "模拟设置", value: "模拟设置", disabled: !plan }, "配置 YAML"]}
                onChange={(value) => setEditor(value === "配置 YAML" ? { session } : undefined)}
              />
              <span className="context">{plan?.model}</span>
              <FlowerEnvironment status={runtime} />
              <span className="spacer" />
              {!yaml && <Validation draft={draft} inputs={inputs} locate={locate} />}
            </div>
            {yaml ? (
              <YamlEditor
                key={session}
                draft={draft}
                inputs={inputs}
                dark={dark}
                target={editor?.session === session ? editor.target : undefined}
                locate={locate}
              />
            ) : (
              <>
                {problem && (
                  <Alert
                    type="error"
                    title={problem.message}
                    action={
                      <Button size="small" onClick={() => locate(problem)}>
                        定位问题
                      </Button>
                    }
                  />
                )}
                {draft.registry.error && (
                  <Alert
                    type="error"
                    title={draft.registry.error.message}
                    action={<Button onClick={() => void draft.registry.refetch()}>重试</Button>}
                  />
                )}
                {issue && <Alert type="warning" title={issue} />}
                <div className="simulation-form">
                  <ConfigProvider componentDisabled={disabled}>
                    <Settings
                      plan={plan}
                      devices={inputs.devices}
                      patch={patch}
                      onWindow={(early_cycles) => draft.edit({ early_cycles })}
                    />
                  </ConfigProvider>
                  <Clients
                    clients={plan.clients}
                    options={inputs.options}
                    cutoff={cutoff}
                    disabled={disabled}
                    patch={patch}
                    onBrowse={onBrowse}
                  />
                </div>
                {inputs.caution &&
                  !inputs.options.some(
                    (p) => plan.clients.some((c) => c.dataset === p.binding) && Object.values(p.skipped).some(Boolean),
                  ) && <p className="caution">{inputs.caution}</p>}
              </>
            )}
          </>
        )}
      </ConfigProvider>
    </div>
  )
}
