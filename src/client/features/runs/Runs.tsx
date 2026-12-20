import { type UseQueryResult, useQueries, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, Button, Empty, Progress, Segmented, Select, Spin } from "antd"
import { CopyPlus, GitCompareArrows, History, ListChecks, Trash2 } from "lucide-react"
import { useState } from "react"
import { aggregation, isFederated } from "../../../contracts/compute/federation"
import { partitionLabel } from "../../../contracts/http/datasets"
import { deviceName } from "../../../contracts/http/devices"
import {
  evaluationLabel,
  evaluationRole,
  isEvaluation,
  isOnnx,
  isWeightEvaluation,
} from "../../../contracts/http/experiments"
import { active, type Run, type RunDetail, type RunReport } from "../../../contracts/http/runs"
import { preparationMessage } from "../../api/environment"
import { count, dateTime } from "../../ui/format"
import { useRemoval } from "../../ui/ResourceActions"
import { useResourceSidebar } from "../../workbench/navigation"
import type { ExperimentStart } from "../experiments/queries"
import { Participants } from "../federation/Participants"
import { Export } from "../models/Export"
import { weightKey } from "../models/queries"
import { type PreviewEstimate, Results } from "../results/Results"
import { Series } from "../transfer/Series"
import { StartTransfer } from "../transfer/StartTransfer"
import { Cancel } from "./Cancel"
import { Events } from "./Events"
import { queueQuery, reportQuery, runQuery, runTitle, stateNames } from "./queries"
import { RunHistory } from "./RunHistory"
import { Artifacts, Configuration } from "./RunPanels"
import { Terminal } from "./Terminal"
import { Training } from "./Training"
import "./runs.css"

interface Props {
  dark: boolean
  visible: boolean
  id: string
  onModel: (id: string) => void
  onSelect: (id: string) => void
  onConfigure: () => void
  onFederation: (request: ExperimentStart) => void
  onExperiment: (version: string, split: string, name: string, yaml: string) => void
  onBrowse: (version: string, split: string) => void
  onPreview: PreviewEstimate
}

function label(run: Run) {
  if (run.trial) return `${runTitle(run)} · ${run.config.model} · ${stateNames[run.state]} · ${run.name}`
  return `R${run.number} · ${run.config.model} · ${run.name} · ${stateNames[run.state]}`
}

function stateColor(run: Run) {
  if (run.state === "succeeded") return "positive"
  if (run.state === "failed") return "negative"
  return active(run.state) ? "link" : "context"
}

function collectReports(queries: UseQueryResult<RunReport>[]) {
  return {
    peers: queries.flatMap((q) => (q.data ? [q.data] : [])),
    error: queries.find((q) => q.error)?.error,
    fetching: queries.some((q) => q.isFetching),
  }
}

function Details({
  run,
  peers,
  ready,
  onModel,
  onReview,
  preferResults,
  onExperiment,
  onFederation,
  onBrowse,
  onPreview,
  dark,
  visible,
}: Props & {
  run: RunDetail
  peers: RunReport[]
  ready: boolean
  onReview: (id: string, reference: string) => void
  preferResults: boolean
}) {
  const [section, setSection] = useState<string>()
  const { config, counts } = run
  const federated = run.clients.length > 0
  const inference = isEvaluation(config)
  const prediction = inference || run.trial?.method === "direct"
  const succeeded = run.state === "succeeded"
  const hasResult = succeeded && run.estimates.length > 0
  const selected =
    section ??
    (run.trial && !preferResults
      ? "迁移对照"
      : hasResult
        ? "结果"
        : !prediction && (active(run.state) || succeeded)
          ? "训练过程"
          : "日志")
  const preparing = run.state === "preparing"
  const total = preparing
    ? prediction
      ? counts[evaluationRole(config)]
      : counts.train + counts.validation + counts.test
    : prediction
      ? 0
      : config.epochs
  const done = run.epoch
  const running = active(run.state)
  return (
    <>
      <div className="run-row run-caption">
        <h2>
          R{run.number} · {run.name}
        </h2>
        <span className={stateColor(run)}>{stateNames[run.state]}</span>
        <span className="context">
          {dateTime(run.createdAt)} · 修订 {run.revision}
        </span>
        <span className="spacer" />
        {running && <Cancel run={run} />}
        {succeeded && !prediction && <Export run={run} onOpen={onModel} />}
        {succeeded && !prediction && !run.trial && !federated && (
          <StartTransfer
            from={run.id}
            onStart={onExperiment}
            onBrowse={() => onBrowse(config.dataset_version_id, config.split_id)}
          />
        )}
        {isOnnx(config) && <Button onClick={() => onModel(config.model_asset_id)}>查看模型</Button>}
        {isWeightEvaluation(config) && (
          <Button onClick={() => onModel(weightKey(config.weight_run_id))}>查看来源权重</Button>
        )}
        {succeeded && !prediction && <Button onClick={() => onModel(weightKey(run.id))}>查看训练权重</Button>}
        <Button
          icon={<CopyPlus size={15} />}
          onClick={() => {
            const name = `${run.name.slice(0, 60)} · R${run.number} 副本`
            if (federated)
              onFederation({ name, yaml: run.yaml, version: config.dataset_version_id, split: config.split_id })
            else onExperiment(config.dataset_version_id, config.split_id, name, run.yaml)
          }}
        >
          用此配置新建
        </Button>
      </div>
      <div className="run-row context run-info">
        {isFederated(config) ? (
          <span>
            {aggregation(config)} · {run.clients.length} 个客户端 · 全局 {config.epochs} 轮 · 每轮本地{" "}
            {config.local_epochs} 轮
          </span>
        ) : (
          <button type="button" className="link" onClick={() => onBrowse(config.dataset_version_id, config.split_id)}>
            {partitionLabel(run)}
          </button>
        )}
        <span>
          {!prediction && (
            <>
              训练 {count(counts.train)} · 验证 {count(counts.validation)} ·{" "}
            </>
          )}
          {evaluationLabel(config)} {count(counts[evaluationRole(config)])}
        </span>
        <span>
          前 {config.early_cycles} 条记录
          {"source_cycles" in config &&
            config.source_cycles &&
            config.early_cycles < config.source_cycles &&
            `（源模型 ${config.source_cycles} 条）`}
        </span>
        <span>
          {config.model} ·{" "}
          {run.environment.gpu
            ? `CUDA ${run.environment.gpu.index}`
            : run.environment.gpu === null
              ? "CPU"
              : deviceName(config.device)}
        </span>
        {inference ? (
          <code>SHA-256 {config.model_sha256.slice(0, 12)}…</code>
        ) : (
          <span>种子 {run.trial?.seed ?? config.seed}</span>
        )}
        {!inference && run.bestEpoch !== null && <span>权重来自第 {run.bestEpoch} 轮</span>}
      </div>
      {running ? (
        <div className="run-progress">
          <div className="run-row">
            <span>{run.message}</span>
            <span className="spacer" />
            {total > 0 && (
              <span>
                {done} / {total} {preparing ? "块" : "轮"}
              </span>
            )}
          </div>
          {total > 0 && <Progress percent={(100 * done) / total} showInfo={false} size="small" status="active" />}
        </div>
      ) : (
        run.state !== "succeeded" && (
          <Alert type={run.state === "failed" ? "error" : "warning"} showIcon title={run.message} />
        )
      )}
      {succeeded && !hasResult && (
        <p className="fine-print">本次没有测试组，已保留训练曲线和权重。可在模型库选择独立划分评估。</p>
      )}
      <div className="run-row run-switch">
        <Segmented
          aria-label="运行详情"
          options={[
            ...(run.trial ? ["迁移对照"] : []),
            { label: "结果", value: "结果", disabled: !hasResult },
            ...(!prediction ? [{ label: federated ? "联邦轮次" : "训练过程", value: "训练过程" }] : []),
            ...(federated ? ["客户端"] : []),
            "配置",
            "产物",
            "日志",
          ]}
          value={selected}
          onChange={(v) => setSection(String(v))}
        />
        {peers.length > 0 && (
          <span className="context">对照 {peers.map((r) => `R${r.number}`).join("、")} · 见结果和配置</span>
        )}
      </div>
      {visible && (
        <>
          {selected === "客户端" && <Participants run={run} onBrowse={onBrowse} />}
          {selected === "迁移对照" && (
            <Series
              dark={dark}
              run={run}
              onOpen={(id) => {
                if (id === run.id) setSection(hasResult ? "结果" : "日志")
                else onReview(id, "")
              }}
              onCompare={(id, ref) => {
                if (id === run.id) setSection("结果")
                onReview(id, ref)
              }}
            />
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
          {selected === "配置" && ready && <Configuration run={run} dark={dark} peers={peers} />}
          {selected === "日志" &&
            (run.environment.engine === "deeplatform" ? <Terminal run={run} /> : <Events run={run} key={run.id} />)}
          {selected === "产物" && <Artifacts run={run} dark={dark} />}
        </>
      )}
    </>
  )
}

export default function Runs(props: Props) {
  const { id, visible, onSelect } = props
  const remove = useRemoval()
  const sidebar = useResourceSidebar()
  const [history, setHistory] = useState(false)
  const [review, setReview] = useState("")
  const [compare, setCompare] = useState<{ id: string; peers: string[] }>({ id: "", peers: [] })
  const [choosingPeer, setChoosingPeer] = useState(false)
  const queue = useQuery({ ...queueQuery(), enabled: visible })
  const list = queue.data?.runs ?? []
  const current = id || list[0]?.id || ""
  const primary = useQuery({ ...runQuery(current), enabled: !!current && visible })
  const run = primary.data
  const environment = queue.data?.environment
  const ids = run?.state === "succeeded" && current === compare.id ? compare.peers : []
  const cache = useQueryClient()
  const {
    peers,
    error: reportError,
    fetching,
  } = useQueries({
    queries: ids.map((id) => ({ ...reportQuery(id), enabled: visible })),
    combine: collectReports,
  })
  const error = queue.error ?? primary.error ?? reportError
  const recent = run && !list.some((r) => r.id === current) ? [run, ...list] : list
  return (
    <div className="page runs-page">
      <div className="run-row run-heading">
        <h1>运行与结果</h1>
        {!sidebar && recent.length > 0 && (
          <Select
            aria-label="查看运行"
            className="run-picker"
            showSearch={{ optionFilterProp: "label" }}
            value={current || undefined}
            placeholder="选择运行"
            options={recent.map((r) => ({ value: r.id, label: label(r) }))}
            onChange={onSelect}
          />
        )}
        {run?.state === "succeeded" && run.estimates.length > 0 && (
          <>
            <Button
              aria-label="对照运行"
              icon={<GitCompareArrows size={15} />}
              loading={fetching}
              onClick={() => {
                setChoosingPeer(true)
                setHistory(true)
              }}
            >
              {ids.length ? `对照运行 (${ids.length})` : "选择对照运行"}
            </Button>
            {ids.length > 0 && (
              <button type="button" className="link" onClick={() => setCompare({ id: current, peers: [] })}>
                清除对照
              </button>
            )}
          </>
        )}
        <span className="spacer" />
        {run && !active(run.state) && (
          <Button
            type="text"
            danger
            icon={<Trash2 size={14} />}
            onClick={() =>
              void remove({
                path: `runs/${run.id}`,
                label: "运行",
                onRemoved: async () => {
                  setCompare({ id: "", peers: [] })
                  setReview("")
                  await cache.invalidateQueries({ queryKey: ["runs"] })
                  onSelect("")
                  await Promise.all(
                    ["experiments", "dataset", "weights", "transfer", "activity", "series"].map((key) =>
                      cache.invalidateQueries({ queryKey: [key] }),
                    ),
                  )
                },
              })
            }
          >
            删除运行
          </Button>
        )}
        {!!queue.data?.total && (
          <Button
            icon={<History size={15} />}
            onClick={() => {
              setChoosingPeer(false)
              setHistory(true)
            }}
          >
            历史记录{queue.data ? ` (${count(queue.data.total)})` : ""}
          </Button>
        )}
      </div>
      {error && (
        <Alert
          type="error"
          title={error.message}
          action={
            <Button
              onClick={() => {
                void queue.refetch()
                if (current) void primary.refetch()
                for (const id of ids) {
                  const { queryKey } = reportQuery(id)
                  if (cache.getQueryState(queryKey)?.status === "error") void cache.refetchQueries({ queryKey })
                }
              }}
            >
              重试
            </Button>
          }
        />
      )}
      {run?.state === "preparing" && environment?.state === "preparing" && (
        <p className="fine-print" role="status">
          {preparationMessage(environment)}
        </p>
      )}
      {run ? (
        <Details
          key={`${current}/${review === current ? ids.join(",") : ""}`}
          {...props}
          run={run}
          peers={peers}
          ready={peers.length === ids.length}
          preferResults={current === review}
          onReview={(id, reference) => {
            setReview(id)
            setCompare({ id, peers: reference ? [reference] : [] })
            onSelect(id)
          }}
        />
      ) : (
        !error &&
        (queue.isLoading || primary.isLoading ? (
          <div className="center">
            <Spin />
          </div>
        ) : (
          <div className="center">
            <Empty
              image={<ListChecks size={52} strokeWidth={1} />}
              styles={{ image: { height: 64 } }}
              description="还没有运行记录"
            >
              <p className="fine-print">在实验配置中选择已保存的划分，确认后提交训练。</p>
              <Button type="primary" onClick={props.onConfigure}>
                前往实验配置
              </Button>
            </Empty>
          </div>
        ))
      )}
      {history && (
        <RunHistory
          primary={choosingPeer ? run : undefined}
          initial={choosingPeer ? peers : []}
          onClose={() => setHistory(false)}
          onOpen={(id) => {
            onSelect(id)
            setHistory(false)
          }}
          onCompare={(peers) => {
            setReview(current)
            setCompare({ id: current, peers })
            setHistory(false)
          }}
        />
      )}
    </div>
  )
}
