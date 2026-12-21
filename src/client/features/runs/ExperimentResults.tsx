import { type UseQueryResult, useQueries, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, Button, Dropdown, Progress, Segmented, Select, Spin } from "antd"
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  CopyPlus,
  Download,
  Ellipsis,
  GitCompareArrows,
  History,
  Trash2,
} from "lucide-react"
import { useState } from "react"
import { aggregation, isFederated } from "../../../contracts/compute/federation"
import {
  controlTrial,
  isControl,
  isTransfer,
  matchesControl,
  trainingEpochs,
} from "../../../contracts/compute/transfer"
import { includedRoles, partitionLabel } from "../../../contracts/http/datasets"
import { deviceName } from "../../../contracts/http/devices"
import {
  type Experiment,
  evaluationRole,
  experimentTask,
  isEvaluation,
  isOnnx,
  isWeightEvaluation,
  missingInputs,
} from "../../../contracts/http/experiments"
import { active, type RunDetail, type RunReport, type SeriesEntry } from "../../../contracts/http/runs"
import { environmentQuery, preparationMessage } from "../../api/environment"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { count, dateTime } from "../../ui/format"
import { roleLabels } from "../datasets/labels"
import { experimentColor, experimentStatus } from "../experiments/queries"
import type { useDraft } from "../experiments/useDraft"
import { Participants } from "../federation/Participants"
import { Export } from "../models/Export"
import { ExportList } from "../models/ExportList"
import { modelsQuery, weightKey } from "../models/queries"
import { type PreviewEstimate, Results } from "../results/Results"
import { Controls } from "../transfer/Controls"
import { RunDomains } from "../transfer/Domains"
import { seriesQuery } from "../transfer/queries"
import { Series } from "../transfer/Series"
import { StartTransfer } from "../transfer/StartTransfer"
import { Cancel } from "./Cancel"
import { CompareExperiments, maxPeers } from "./CompareExperiments"
import { Events } from "./Events"
import { comparisonLabel, reportQuery, runQuery, runTitle, stateNames, trialTitle } from "./queries"
import { Artifacts, Configuration } from "./RunPanels"
import { Terminal } from "./Terminal"
import { Training } from "./Training"
import "./runs.css"

const RevisionHistory = feature(() => import("../experiments/RevisionHistory"))

interface Props {
  dark: boolean
  visible: boolean
  draft: ReturnType<typeof useDraft>
  experiment: Experiment
  onModel: (id: string) => void
  onEvaluate: (model?: string) => void
  onRun: (id: string) => void
  onBrowse: (version?: string, split?: string) => void
  onPreview: PreviewEstimate
}

function collectReports(queries: UseQueryResult<RunReport>[]) {
  return {
    peers: queries.flatMap((q) => (q.data ? [q.data] : [])),
    error: queries.find((q) => q.error)?.error,
  }
}

function Details({
  run,
  peers,
  ready,
  onModel,
  onEvaluate,
  onBrowse,
  onPreview,
  dark,
  visible,
  draft,
  compare,
  setCompared,
  rows,
  loadingRows,
  review,
  compared,
  experiment,
  onRun,
}: Props & {
  run: RunDetail
  peers: RunReport[]
  ready: boolean
  compare: () => void
  setCompared: (ids: string[]) => void
  rows?: SeriesEntry[]
  loadingRows: boolean
  compared: string[]
  review: (id: string, compare?: string[]) => void
}) {
  const comparing = compared.length > 0
  const [section, setSection] = useState<string>()
  const { config, counts } = run
  const frozen = experiment.removedSplits.includes(config.split_id)
  const browse = () => (frozen ? onBrowse() : onBrowse(config.dataset_version_id, config.split_id))
  const federated = run.clients.length > 0
  const inference = isEvaluation(config)
  const transfer = isTransfer(config) && run.trial ? config : undefined
  const missing = missingInputs(experiment)
  const control = isControl(run.trial) ? run.trial : undefined
  const main =
    control && transfer
      ? rows?.find(
          ({ trial }) =>
            trial &&
            !isControl(trial) &&
            matchesControl(control, controlTrial(trial, control.method, transfer.seed), transfer.seed),
        )
      : undefined
  const prediction = inference || run.trial?.method === "direct"
  const succeeded = run.state === "succeeded"
  const trained = succeeded && !prediction
  const [selectedExport, setSelectedExport] = useState("")
  const models = useQuery({ ...modelsQuery, enabled: visible && trained })
  const exports = trained ? models.data?.filter((asset) => asset.sourceId === run.id) : undefined
  const hasResult = succeeded && run.estimates.length > 0
  const running = active(run.state)
  const activeId = experiment.running > 0 ? experiment.runId : null
  const selected =
    section && (section !== "结果" || hasResult)
      ? section
      : hasResult
        ? "结果"
        : !prediction && (running || succeeded)
          ? "训练过程"
          : "日志"
  const total = !prediction && run.state === "training" ? trainingEpochs(config, run.trial) : 0
  const environment = useQuery({ ...environmentQuery("training"), enabled: visible && run.state === "preparing" })
  return (
    <>
      <div className="run-row run-caption">
        {run.trial &&
          (transfer && rows && rows.length > 1 ? (
            <Select
              aria-label="切换微调或对照"
              className="trial-select"
              value={run.id}
              onChange={(id) => review(id)}
              options={rows
                .toSorted((a, b) => Number(isControl(a.trial)) - Number(isControl(b.trial)))
                .map((r) => ({
                  value: r.id,
                  label: `${isControl(r.trial) ? "对照 · " : ""}${trialTitle(r, transfer.seed)} · ${stateNames[r.state]}`,
                }))}
            />
          ) : (
            <h2>{runTitle(run)}</h2>
          ))}
        {main && (
          <Button type="link" icon={<ArrowLeft size={15} />} onClick={() => review(main.id)}>
            返回微调结果
          </Button>
        )}
        {!running && activeId && activeId !== run.id && (
          <Button type="link" onClick={() => review(activeId)}>
            查看进度
          </Button>
        )}
        {hasResult && (
          <Button icon={<GitCompareArrows size={15} />} onClick={compare}>
            {comparing ? "修改对照" : "对比其他实验"}
          </Button>
        )}
        {comparing && (
          <Button type="link" onClick={() => setCompared([])}>
            清除对照
          </Button>
        )}
        <span className="spacer" />
        {running && <Cancel run={run} />}
        {trained && <Button onClick={() => onEvaluate(weightKey(run.id))}>用此权重评估</Button>}
        {trained && <Export run={run} onOpen={setSelectedExport} />}
        {trained && !run.trial && !federated && (
          <StartTransfer
            from={run.id}
            onStart={(version, split, name, yaml) => draft.create({ version, split, name, yaml })}
            onBrowse={browse}
          />
        )}
        {!experiment.removedInput && isOnnx(config) && (
          <Button onClick={() => onModel(config.model_asset_id)}>查看模型</Button>
        )}
        {!experiment.removedInput && isWeightEvaluation(config) && (
          <Button onClick={() => onModel(weightKey(config.weight_run_id))}>查看来源权重</Button>
        )}
        {trained && <Button onClick={() => onModel(weightKey(run.id))}>查看训练权重</Button>}
      </div>
      <div className="run-row context run-info">
        {isFederated(config) ? (
          <span>
            {aggregation(config)} · {run.clients.length} 个客户端 · Rounds {config.epochs} · Local Epochs{" "}
            {config.local_epochs}
          </span>
        ) : frozen ? (
          <span>{partitionLabel(run)} · 快照</span>
        ) : (
          <button type="button" className="link" onClick={browse}>
            {partitionLabel(run)}
          </button>
        )}
        <span>
          {(prediction ? [evaluationRole(config)] : includedRoles.filter((role) => counts[role]))
            .map((role) => `${roleLabels[role]} ${count(counts[role])}`)
            .join(" · ")}
        </span>
        <span>
          前 {config.early_cycles} 条记录
          {"source_cycles" in config &&
            config.source_cycles &&
            config.early_cycles < config.source_cycles &&
            `（源模型 ${config.source_cycles} 条）`}
        </span>
        <span>
          {run.environment.gpu
            ? `CUDA ${run.environment.gpu.index}`
            : run.environment.gpu === null
              ? "CPU"
              : deviceName(config.device)}
        </span>
        {!inference && !run.trial && <span>Seed {config.seed}</span>}
        {succeeded && !inference && run.bestEpoch !== null && (
          <span>
            Checkpoint · {federated ? "Round" : "Epoch"} {run.bestEpoch}
          </span>
        )}
      </div>
      {trained && models.error && (
        <Alert
          type="warning"
          title={models.error.message}
          action={<Button onClick={() => void models.refetch()}>重试加载 ONNX</Button>}
        />
      )}
      {exports && exports.length > 0 && (
        <ExportList
          assets={exports}
          federated={federated}
          dark={dark}
          selected={selectedExport}
          onSelect={setSelectedExport}
          onEvaluate={onEvaluate}
          onRemoved={(id) => setSelectedExport((current) => (current === id ? "" : current))}
        />
      )}
      {running ? (
        <div className="run-progress">
          <div className="run-row">
            <span>{run.message}</span>
            <span className="spacer" />
            {total > 0 && (
              <span>
                {federated ? "Round" : "Epoch"} {run.epoch} / {total}
              </span>
            )}
          </div>
          {run.state === "preparing" && environment.data?.state === "preparing" && (
            <p className="fine-print" role="status">
              {preparationMessage(environment.data)}
            </p>
          )}
          {total > 0 && <Progress percent={(100 * run.epoch) / total} showInfo={false} size="small" status="active" />}
        </div>
      ) : (
        run.state !== "succeeded" && (
          <Alert type={run.state === "failed" ? "error" : "warning"} showIcon title={run.message} />
        )
      )}
      {succeeded && !hasResult && (prediction || counts.test > 0) && (
        <Alert type="warning" showIcon title="未读取到逐电芯预测，请查看日志和产物。" />
      )}
      <div className="run-row run-switch">
        <Segmented
          aria-label="实验详情"
          options={[
            ...(hasResult ? ["结果"] : []),
            ...(!prediction ? [{ label: federated ? "联邦训练" : "训练过程", value: "训练过程" }] : []),
            ...(federated ? ["客户端"] : []),
            ...(transfer ? ["对照", "域分析"] : []),
            "配置",
            "产物",
            "日志",
          ]}
          value={selected}
          onChange={(v) => setSection(String(v))}
        />
        {peers.length > 0 && (
          <span className="context">已选对照 · {peers.map((r) => comparisonLabel(r, [run, ...peers])).join("、")}</span>
        )}
        {comparing && selected !== "结果" && hasResult && (
          <Button type="link" size="small" onClick={() => setSection("结果")}>
            查看对比结果
          </Button>
        )}
      </div>
      {visible && (
        <>
          {transfer && rows && (selected === "结果" || selected === "对照") && (
            <Controls
              run={run}
              experiment={experiment}
              rows={rows}
              onOpen={review}
              selected={compared}
              limit={maxPeers}
              onCompare={(id) =>
                setCompared(compared.includes(id) ? compared.filter((c) => c !== id) : [...compared, id])
              }
            />
          )}
          {selected === "对照" && transfer && loadingRows && <Spin />}
          {selected === "对照" && transfer && rows && (
            <Series
              dark={dark}
              run={run}
              rows={rows}
              onSource={
                experiment.removedInput ? undefined : run.trial?.importedSource ? (id) => onModel(weightKey(id)) : onRun
              }
              onOpen={review}
              onCompare={(id, ref) => review(id, [ref])}
            />
          )}
          {selected === "域分析" &&
            transfer &&
            (missing ? (
              <p className="context">域分析需要原始权重和目标划分。</p>
            ) : (
              <RunDomains config={transfer} dark={dark} trial={run.trial} />
            ))}
          {selected === "客户端" && (
            <Participants run={run} removedSplits={experiment.removedSplits} onBrowse={onBrowse} />
          )}
          {(selected === "结果" || selected === "配置") && !ready && (
            <p className="fine-print" role="status">
              等待全部对照记录。可清除对照，单独查看当前运行。
            </p>
          )}
          {selected === "结果" && hasResult && ready && (
            <Results run={run} dark={dark} peers={peers} onPreview={onPreview} />
          )}
          {selected === "训练过程" && <Training run={run} dark={dark} />}
          {selected === "配置" && ready && (
            <Configuration run={run} dark={dark} peers={peers} display={draft.names.display} />
          )}
          {selected === "日志" &&
            (run.environment.engine === "deeplatform" ? <Terminal run={run} /> : <Events run={run} key={run.id} />)}
          {selected === "产物" && <Artifacts run={run} dark={dark} />}
        </>
      )}
    </>
  )
}

/** 提交后留在同一个实验。默认呈现主实验，只有主动切换才展示对照任务。 */
export default function ExperimentResults(props: Props) {
  const { draft, experiment, visible, dark } = props
  const missing = missingInputs(experiment)
  const [history, setHistory] = useState(false)
  const [choosing, setChoosing] = useState(false)
  // Follow the list's status on entry, then keep the selected trial while the queue advances.
  const [task, setTask] = useState(draft.taskId ?? experiment.runId)
  const [ids, setIds] = useState<string[]>([])
  const [revision, setRevision] = useState(0)
  const current = task ?? experiment.runId ?? ""
  const primary = useQuery({ ...runQuery(current), enabled: !!current && visible })
  const run = primary.data
  const multiple = experiment.runs + experiment.controls > 1
  const group = useQuery({
    ...seriesQuery(draft.saved?.runId ?? current),
    enabled: visible && experiment.kind === "transfer" && multiple && !!current,
  })
  const cache = useQueryClient()
  const { peers, error: reportError } = useQueries({
    queries: ids.map((id) => ({ ...reportQuery(id), enabled: visible })),
    combine: collectReports,
  })
  const error = primary.error ?? reportError
  function review(id: string, compare: string[] = []) {
    setTask(id)
    setIds(compare)
    setChoosing(false)
    setRevision((v) => v + 1)
  }

  return (
    <div className="page runs-page">
      {draft.pendingSwitch}
      <div className="run-row run-heading">
        <Button type="link" icon={<ArrowLeft size={15} />} onClick={() => draft.switchTo()}>
          {draft.federation ? "模拟列表" : "实验列表"}
        </Button>
        <span className="spacer" />
        <Button icon={<CopyPlus size={15} />} onClick={() => draft.duplicate(experiment)}>
          用此配置新建
        </Button>
        <Dropdown
          trigger={["click"]}
          menu={{
            items: [
              { key: "history", label: "修订历史", icon: <History size={15} />, onClick: () => setHistory(true) },
              {
                key: "export",
                label: "导出 YAML",
                icon: <Download size={15} />,
                onClick: () => void draft.exportYaml(),
              },
              {
                key: "archive",
                label: experiment.archived ? "还原实验" : "归档实验",
                disabled: !!(experiment.running || experiment.controlsRunning),
                icon: experiment.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />,
                onClick: () => draft.toggleArchive.mutate(experiment),
              },
              {
                key: "remove",
                label: "删除实验",
                danger: true,
                disabled: !!(experiment.running || experiment.controlsRunning),
                icon: <Trash2 size={15} />,
                onClick: () => void draft.removeDraft(experiment),
              },
            ],
          }}
        >
          <Button aria-label="更多实验操作" icon={<Ellipsis size={15} />} />
        </Dropdown>
      </div>
      <div className="run-row run-caption">
        <h1>{experiment.name}</h1>
        {experiment.state && <span className={experimentColor(experiment)}>{experimentStatus(experiment)}</span>}
        {!!experiment.controlsRunning && <span className="link">{experiment.controlsRunning} 项对照进行中</span>}
        {experiment.archived && <span className="context">已归档</span>}
        <span className="context">
          {experimentTask(experiment)} · {experiment.model} · {dateTime(experiment.submittedAt ?? experiment.updatedAt)}
        </span>
      </div>
      {missing && <p className="context">{missing}。复用配置时请重新选择输入。</p>}
      {error && (
        <Alert
          type="error"
          title={error.message}
          action={
            <Button
              onClick={() => {
                void primary.refetch()
                for (const id of ids) void cache.refetchQueries({ queryKey: reportQuery(id).queryKey })
              }}
            >
              重试
            </Button>
          }
        />
      )}
      {primary.isLoading && (
        <div className="center">
          <Spin />
        </div>
      )}
      {multiple && group.error && (
        <Alert
          type="warning"
          title={group.error.message}
          action={<Button onClick={() => void group.refetch()}>重试加载对照</Button>}
        />
      )}
      {run && (
        <Details
          rows={multiple ? group.data : run.trial ? [run] : undefined}
          loadingRows={group.isLoading}
          review={review}
          {...props}
          key={`${current}-${revision}`}
          run={run}
          peers={peers}
          ready={peers.length === ids.length}
          compared={ids}
          compare={() => setChoosing(true)}
          setCompared={setIds}
        />
      )}
      {choosing && run && (
        <CompareExperiments
          primary={run}
          initial={peers}
          onClose={() => setChoosing(false)}
          onCompare={(selected) => review(current, selected)}
        />
      )}
      {history && (
        <AsyncView label="修订历史">
          <RevisionHistory
            display={draft.names.display}
            saved={experiment}
            current={experiment}
            dark={dark}
            locked
            onClose={() => setHistory(false)}
            onLoad={(name, yaml) => draft.duplicate({ name, yaml })}
          />
        </AsyncView>
      )}
    </div>
  )
}
