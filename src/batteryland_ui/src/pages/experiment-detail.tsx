import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertCircle, ChevronDown, Download, Loader2, Square } from "lucide-react"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { PageHeader, PageShell, Panel, Section } from "@/components/layout"
import { api, download } from "../api/client"
import type { Artifact, Experiment, Metric } from "../api/types"
import { useFederatedExperimentHighlight } from "../app/shell"
import { ChartFrame } from "../components/chart-frame"
import { ChartView, type ViewChart } from "../components/chart-view"
import { Empty, ErrorNotice, Loading, Modal, StateTag } from "../components/common"
import { ConfirmDialog } from "../components/confirm-dialog"
import { ExperimentArtifactTree } from "../components/experiment-artifact-tree"
import { LazyCodeEditor } from "../components/lazy-code-editor"
import { NextStep, NextStepInline } from "../components/next-step"
import { Alert, AlertDescription } from "../components/ui/alert"
import { Button } from "../components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/ui/collapsible"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table"
import { FederatedRoomPanel } from "../features/federated-room/room-panel"
import { groupArtifacts, isTextPreviewable, previewLanguage } from "../lib/artifact-tree"
import { type FederatedClientsFile, type FederatedMetricValue, parseFederatedClients } from "../lib/federated"
import { date, partitions } from "../lib/format"
import { invalidateQueries, qk } from "../lib/query-keys"
import { cn } from "../lib/utils"

const activeStates = new Set(["queued", "starting", "running", "stopping"])
const terminal = new Set(["succeeded", "failed", "stopped", "cancelled", "needs_reconciliation"])

function metricText(value: number | null): string {
  return value === null ? "—" : value.toLocaleString("zh-CN", { maximumFractionDigits: 4 })
}

function metricCharts(metrics: Metric[]): ViewChart[] {
  const groups = new Map<
    string,
    { stage: string; name: string; unit: string; points: Array<{ x: number; y: number }> }
  >()
  for (const metric of metrics) {
    if (metric.epoch === null || metric.value === null) continue
    const key = `${metric.stage}\u0000${metric.name}`
    const group = groups.get(key) ?? {
      stage: metric.stage,
      name: metric.name,
      unit: metric.unit,
      points: [],
    }
    group.points.push({ x: metric.epoch, y: metric.value })
    groups.set(key, group)
  }
  return [...groups.entries()].map(([key, group]) => ({
    id: `federated-metric-${key}`,
    kind: "line",
    title: `${group.stage} · ${group.name}`,
    x_axis: { label: "轮次", unit: null, value_type: "number" },
    y_axis: {
      label: group.name,
      unit: group.unit && group.unit !== "unknown" ? group.unit : null,
      value_type: "number",
    },
    series: [
      {
        id: key,
        label: group.name,
        points: [...group.points].sort((left, right) => left.x - right.x),
      },
    ],
    warnings: [],
  }))
}

function metricCell(values: FederatedMetricValue[]) {
  if (values.length === 0) return "—"
  return (
    <span className="flex flex-col gap-0.5">
      {values.map((metric) => (
        <span key={metric.name} className="whitespace-nowrap">
          <span className="text-muted-foreground">{metric.name} </span>
          <span className="font-mono text-xs">{metricText(metric.value)}</span>
        </span>
      ))}
    </span>
  )
}

/** The last round's per-client metrics: the final model measured on each client's own data. */
function FederatedClientsTables({ data }: { data: FederatedClientsFile }) {
  if (!data.last) return null
  const round = data.last
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-sm leading-[1.4] font-semibold">
        最后一轮{round.round === null ? "" : `（第 ${round.round} 轮）`}
      </h3>
      <div className="overflow-hidden rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {["名称", "样本数", "训练损失", "验证指标", "测试指标"].map((head) => (
                <TableHead key={head} numeric={head !== "名称"}>
                  {head}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {round.clients.map((client) => (
              <TableRow key={client.name}>
                <TableCell>{client.name}</TableCell>
                <TableCell numeric>
                  {client.samples === null ? "—" : client.samples.toLocaleString()}
                </TableCell>
                <TableCell numeric className="font-mono text-xs">
                  {metricText(client.loss)}
                </TableCell>
                <TableCell numeric>{metricCell(client.validation)}</TableCell>
                <TableCell numeric>{metricCell(client.test)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}

function displayLogText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.slice(line.lastIndexOf("\r") + 1))
    .join("\n")
}

type LogStreamState = { cursor: string | undefined; text: string }
type ExperimentLogState = { id: string; console: LogStreamState; train: LogStreamState }

function emptyLogState(id: string): ExperimentLogState {
  return {
    id,
    console: { cursor: undefined, text: "" },
    train: { cursor: undefined, text: "" },
  }
}

export default function ExperimentDetailPage() {
  const { id = "" } = useParams()
  const client = useQueryClient()
  const [logState, setLogState] = useState(() => emptyLogState(id))
  const [followState, setFollowState] = useState({ id, enabled: true })
  const [previewArtifact, setPreviewArtifact] = useState<Artifact | null>(null)
  const [predictionsOpen, setPredictionsOpen] = useState(false)
  const [stopOpen, setStopOpen] = useState(false)
  const logRef = useRef<HTMLPreElement>(null)
  const appliedLogChunks = useRef<{
    console: { id: string; data: object } | null
    train: { id: string; data: object } | null
  }>({ console: null, train: null })
  const experiment = useQuery({
    queryKey: qk.experiment(id),
    queryFn: ({ signal }) => api.experiment(id, signal),
  })
  const status = useQuery({
    queryKey: qk.experimentStatus(id),
    queryFn: ({ signal }) => api.experimentStatus(id, signal),
    enabled: activeStates.has(experiment.data?.state ?? ""),
    refetchInterval: (query) => (terminal.has(query.state.data?.state ?? "") ? false : 2000),
  })
  const row =
    experiment.data && status.data && status.data.revision >= experiment.data.revision
      ? { ...experiment.data, ...status.data }
      : experiment.data
  const state = row?.state ?? ""
  const active = activeStates.has(state)
  const result = useQuery({
    queryKey: qk.result(id),
    queryFn: ({ signal }) => api.results(id, signal),
    enabled: terminal.has(state),
    refetchInterval: false,
  })
  const artifacts = useQuery({
    queryKey: qk.artifacts(id),
    queryFn: ({ signal }) => api.artifacts(id, signal),
    enabled: Boolean(experiment.data),
  })
  const checkpoint = useQuery({
    queryKey: qk.checkpoint(row?.checkpoint_id),
    queryFn: ({ signal }) => api.checkpoint(row?.checkpoint_id ?? "", signal),
    enabled: Boolean(row?.checkpoint_id),
  })
  const isFederated = Boolean(row?.federated)
  useFederatedExperimentHighlight(isFederated)
  const metrics = useQuery({
    queryKey: qk.experimentMetrics(id),
    queryFn: async ({ signal }) => {
      const first = await api.metrics(id, { page: 1, page_size: 200 }, signal)
      const items = [...first.items]
      const pages = Math.ceil(first.total / first.page_size)
      for (let page = 2; page <= pages; page += 1) {
        const next = await api.metrics(id, { page, page_size: 200 }, signal)
        items.push(...next.items)
      }
      return items
    },
    enabled: isFederated && Boolean(row) && state !== "draft" && state !== "cancelled",
    refetchInterval: active ? 5000 : false,
  })
  const charts = useMemo(() => metricCharts(metrics.data ?? []), [metrics.data])
  const clientsArtifact = (artifacts.data ?? []).find((item) => item.name === "federated_clients.json")
  const clientsFile = useQuery({
    queryKey: qk.artifactPreview(clientsArtifact?.id),
    queryFn: ({ signal }) => api.artifactText(clientsArtifact?.id ?? "", signal),
    enabled: Boolean(clientsArtifact),
  })
  const federatedClients = useMemo(() => parseFederatedClients(clientsFile.data), [clientsFile.data])
  useEffect(() => {
    if (status.data && terminal.has(status.data.state)) {
      void invalidateQueries(client, qk.artifacts(id))
    }
  }, [client, id, status.data])
  const artifactPreviewable = previewArtifact ? isTextPreviewable(previewArtifact.name) : false
  const artifactPreviewText = useQuery({
    queryKey: qk.artifactPreview(previewArtifact?.id),
    queryFn: ({ signal }) => api.artifactText(previewArtifact?.id ?? "", signal),
    enabled: Boolean(previewArtifact) && artifactPreviewable,
  })
  // Keep each stream's cursor under its experiment ID. A route change therefore
  // queries the new run from the beginning, without a post-render reset race.
  const currentLogs = logState.id === id ? logState : emptyLogState(id)
  const consoleLogs = useQuery({
    queryKey: qk.logs(id, "console", currentLogs.console.cursor),
    queryFn: ({ signal }) => api.logs(id, "console", currentLogs.console.cursor, signal),
    enabled: Boolean(state && state !== "draft" && state !== "cancelled"),
    refetchInterval: (query) => (terminal.has(query.state.data?.state ?? "") ? false : 1500),
  })
  const needsTrainFallback =
    Boolean(state && state !== "draft" && state !== "cancelled") &&
    currentLogs.console.text.length === 0 &&
    (consoleLogs.isSuccess || consoleLogs.isError)
  const trainLogs = useQuery({
    queryKey: qk.logs(id, "train", currentLogs.train.cursor),
    queryFn: ({ signal }) => api.logs(id, "train", currentLogs.train.cursor, signal),
    enabled: needsTrainFallback,
    refetchInterval: (query) => (terminal.has(query.state.data?.state ?? "") ? false : 1500),
  })
  const logText = currentLogs.console.text || currentLogs.train.text
  const followLogs = followState.id !== id || followState.enabled
  const logs = {
    error:
      currentLogs.console.text.length > 0
        ? consoleLogs.error
        : needsTrainFallback
          ? trainLogs.error
          : consoleLogs.error,
  }

  useEffect(() => {
    const chunk = consoleLogs.data
    if (!chunk) return
    const requestCursor = currentLogs.console.cursor
    const applied = appliedLogChunks.current.console
    if (applied?.id === id && applied.data === chunk) return
    appliedLogChunks.current.console = { id, data: chunk }
    setLogState((previous) => {
      const current = previous.id === id ? previous : emptyLogState(id)
      if (current.console.cursor !== requestCursor) return previous
      const text = (current.console.text + chunk.text).slice(-500_000)
      const cursor = chunk.eof ? current.console.cursor : chunk.next_cursor
      if (text === current.console.text && cursor === current.console.cursor) return previous
      return { ...current, console: { text, cursor } }
    })
  }, [consoleLogs.data, currentLogs.console.cursor, id])
  useEffect(() => {
    const chunk = trainLogs.data
    if (!chunk) return
    const requestCursor = currentLogs.train.cursor
    const applied = appliedLogChunks.current.train
    if (applied?.id === id && applied.data === chunk) return
    appliedLogChunks.current.train = { id, data: chunk }
    setLogState((previous) => {
      const current = previous.id === id ? previous : emptyLogState(id)
      if (current.train.cursor !== requestCursor) return previous
      const text = (current.train.text + chunk.text).slice(-500_000)
      const cursor = chunk.eof ? current.train.cursor : chunk.next_cursor
      if (text === current.train.text && cursor === current.train.cursor) return previous
      return { ...current, train: { text, cursor } }
    })
  }, [currentLogs.train.cursor, id, trainLogs.data])
  useEffect(() => {
    if (followLogs && logText && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
  }, [followLogs, logText])
  async function updateRun(response: Experiment) {
    const statusKey = qk.experimentStatus(id)
    await client.cancelQueries({ queryKey: statusKey })
    client.setQueryData(statusKey, {
      id: response.id,
      state: response.state,
      revision: response.revision,
      resolved_device: response.resolved_device,
      actual_device: response.actual_device,
      actual_gpu_uuid: response.actual_gpu_uuid,
    })
    client.setQueryData(qk.experiment(id), response)
    void invalidateQueries(client, qk.experimentsPrefix())
  }
  const submit = useMutation({ mutationFn: () => api.submit(id), onSuccess: updateRun })
  const stop = useMutation({
    mutationFn: () => api.stop(id),
    onSuccess: async (response) => {
      await updateRun(response)
      setStopOpen(false)
    },
  })
  const artifactDownload = useMutation({
    mutationFn: (artifact: Artifact) =>
      download(`/artifacts/${encodeURIComponent(artifact.id)}/download`, artifact.name),
  })
  const exportModel = useMutation({
    mutationFn: (precision: "fp32" | "fp16" | "int8") =>
      download(
        `/experiments/${encodeURIComponent(id)}/export?precision=${precision}`,
        `${experiment.data?.name ?? "model"}-${precision}.zip`,
      ),
  })
  const runGroups = useMemo(() => groupArtifacts(artifacts.data ?? []), [artifacts.data])
  const receipt = (row?.receipt ?? {}) as Record<string, unknown>
  const executionSupported = receipt.execution_supported === true
  const succeededNextSteps =
    row?.state === "succeeded" && Boolean(row.checkpoint_id) && Boolean(result.data?.available)
  const metadata: Array<{ label: string; content: ReactNode; wide?: boolean }> = row
    ? [
        {
          label: "实验 ID",
          content: <code className="font-mono text-[11px] break-all">{row.experiment_id}</code>,
        },
        { label: "创建时间", content: date(row.created_at) },
        {
          label: "数据集",
          content: row.federated ? (
            <span className="text-muted-foreground">各客户端加入时自选</span>
          ) : row.split_id ? (
            <Link to={`/data?view=datasets&open=${row.split_id}`} className="text-primary hover:underline">
              {row.split_id} · v{row.split_version}
            </Link>
          ) : (
            "—"
          ),
        },
        {
          label: "训练集",
          content: row.federated ? "—" : (row.split_counts.train?.toLocaleString() ?? "—"),
        },
        {
          label: "验证集",
          content: row.federated ? "—" : (row.split_counts.val?.toLocaleString() ?? "—"),
        },
        {
          label: "测试集",
          content: row.federated ? "—" : (row.split_counts.test?.toLocaleString() ?? "—"),
        },
        ...(row.checkpoint_id
          ? [
              {
                label: "绑定权重",
                content: checkpoint.data ? (
                  <span>
                    <Link
                      to={`/weights?q=${encodeURIComponent(checkpoint.data.name)}`}
                      className="text-primary hover:underline"
                    >
                      {checkpoint.data.name}
                    </Link>
                    <span className="text-muted-foreground">
                      {" · "}
                      {checkpoint.data.model.type ?? checkpoint.data.component?.type ?? "—"}
                    </span>
                  </span>
                ) : (
                  <code className="font-mono text-[11px] break-all">{row.checkpoint_id}</code>
                ),
              },
            ]
          : []),
        {
          label: "Provider 版本",
          content: <code className="font-mono text-[11px] break-all">{row.provider_commit}</code>,
        },
      ]
    : []

  return (
    <PageShell>
      <PageHeader
        back={{
          to: isFederated ? "/federated/experiments" : "/experiments",
          label: isFederated ? "返回联邦实验" : "返回实验列表",
        }}
        title={row?.name ?? (isFederated ? "联邦实验详情" : "实验详情")}
        description={
          row
            ? row.state === "draft"
              ? `配置版本 v${row.version} · 草稿`
              : `配置版本 v${row.version} · 只读；调整请新建实验。`
            : "查看实验配置、运行日志和产物。"
        }
        actions={
          <>
            {row?.state === "draft" && (
              <Button variant="outline" asChild>
                <Link to={`/experiments/new?edit=${id}`}>编辑配置</Link>
              </Button>
            )}
            {row?.state === "draft" && (
              <Button
                disabled={!executionSupported || submit.isPending}
                title={executionSupported ? undefined : "当前任务暂不支持提交，可保存草稿。"}
                onClick={() => submit.mutate()}
              >
                {submit.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                提交训练
              </Button>
            )}
            {active && (
              <Button
                variant="destructive"
                disabled={stop.isPending}
                onClick={() => {
                  stop.reset()
                  setStopOpen(true)
                }}
              >
                {stop.isPending ? (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                ) : (
                  <Square aria-hidden="true" />
                )}
                终止实验
              </Button>
            )}
            {row && !["draft", "failed", "stopped"].includes(row.state) && (
              <Button variant="outline" asChild>
                <Link to={`/experiments/new?template=${encodeURIComponent(id)}`}>以此为模板新建实验</Link>
              </Button>
            )}
          </>
        }
      />
      <ErrorNotice
        error={
          experiment.error ??
          status.error ??
          result.error ??
          artifacts.error ??
          logs.error ??
          submit.error ??
          stop.error ??
          artifactDownload.error ??
          exportModel.error
        }
      />
      {row?.state === "draft" && !executionSupported && (
        <Alert className="border-warning/30 bg-warning/10 text-warning">
          <AlertCircle aria-hidden="true" />
          <AlertDescription className="text-current">
            当前配置暂不能提交运行，请重新校验并补齐权重或数据集。
          </AlertDescription>
        </Alert>
      )}
      {row?.state === "draft" && executionSupported && (
        <NextStepInline>草稿已保存 · 下一步：点击页头「提交训练」</NextStepInline>
      )}
      {row?.state === "queued" && (
        <NextStep
          title="实验已排队"
          actions={
            <Button asChild size="sm">
              <Link to="/scheduler#jobs">查看任务队列</Link>
            </Button>
          }
        >
          在「调度与资源」的「任务队列」查看位置和资源。
        </NextStep>
      )}
      {(row?.state === "failed" || row?.state === "stopped") && (
        <NextStep
          title="实验未完成"
          actions={
            <Button asChild size="sm">
              <Link to={`/experiments/new?template=${encodeURIComponent(id)}`}>编辑配置</Link>
            </Button>
          }
        >
          原实验配置保持不变，可复制后调整再运行。
        </NextStep>
      )}
      {experiment.isPending ? (
        <Loading />
      ) : (
        row && (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
            <div className="flex min-w-0 flex-col gap-6">
              {isFederated && (
                <Panel title="房间与客户端" bodyClassName="flex flex-col gap-4">
                  <FederatedRoomPanel experimentId={id} refetchWhileRunning={active || state === "queued"} />
                </Panel>
              )}
              <Panel
                title="运行信息"
                actions={<StateTag state={row.state} />}
                bodyClassName="flex flex-col gap-4"
              >
                <dl className="grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-[repeat(2,minmax(0,1fr))] xl:grid-cols-[repeat(4,minmax(0,1fr))]">
                  {[
                    { label: "请求设备", value: row.requested_device ?? "—", mono: false },
                    { label: "调度设备", value: row.resolved_device ?? "等待调度", mono: false },
                    { label: "实际设备", value: row.actual_device ?? "等待运行记录", mono: false },
                    { label: "GPU UUID", value: row.actual_gpu_uuid ?? "—", mono: true },
                  ].map((item) => (
                    <div key={item.label} className="min-w-0 bg-background p-3">
                      <dt className="text-xs text-muted-foreground">{item.label}</dt>
                      <dd
                        className={cn(
                          "mt-1 text-sm font-medium break-words",
                          item.mono && "font-mono text-[11px] break-all",
                        )}
                      >
                        {item.value}
                      </dd>
                    </div>
                  ))}
                </dl>
                <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                  {metadata.map((item) => (
                    <div key={item.label} className={cn("min-w-0", item.wide && "sm:col-span-2")}>
                      <dt className="text-xs text-muted-foreground">{item.label}</dt>
                      <dd className="mt-1 text-[13px] break-words">{item.content}</dd>
                    </div>
                  ))}
                </dl>
              </Panel>

              <Panel title="运行日志">
                {row.state === "draft" ? (
                  <p className="text-sm text-muted-foreground">提交训练后可在此查看日志。</p>
                ) : (
                  <div className="relative">
                    {!logText && (consoleLogs.isPending || (needsTrainFallback && trainLogs.isPending)) ? (
                      <Loading label="等待训练日志" />
                    ) : (
                      <pre
                        ref={logRef}
                        onScroll={(event) => {
                          const element = event.currentTarget
                          const atBottom =
                            element.scrollHeight - element.scrollTop - element.clientHeight <= 24
                          setFollowState((previous) =>
                            previous.id === id && previous.enabled === atBottom
                              ? previous
                              : { id, enabled: atBottom },
                          )
                        }}
                        className="max-h-[520px] min-h-[200px] overflow-auto rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs leading-relaxed whitespace-pre"
                      >
                        {logText ? displayLogText(logText) : "暂无日志输出。"}
                      </pre>
                    )}
                    {logText && !followLogs && (
                      <Button
                        size="xs"
                        variant="secondary"
                        className="absolute right-3 bottom-3 shadow-sm"
                        onClick={() => {
                          setFollowState({ id, enabled: true })
                          if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
                        }}
                      >
                        <ChevronDown aria-hidden="true" />
                        回到最新
                      </Button>
                    )}
                  </div>
                )}
              </Panel>

              <Panel
                title="实验结果"
                bodyClassName="flex flex-col gap-4"
                actions={
                  <span className="flex items-center gap-3">
                    {isFederated && result.data?.available && (
                      <Link
                        to={`/weights?q=${encodeURIComponent(row.name)}`}
                        className="text-xs text-primary hover:underline"
                      >
                        最终权重
                      </Link>
                    )}
                    <span className="text-xs text-muted-foreground">
                      {result.data?.available ? `结果版本 v${result.data.version}` : "运行结束后读取"}
                    </span>
                  </span>
                }
              >
                {isFederated && charts.length > 0 && (
                  <div className="flex flex-col gap-3">
                    <h3 className="text-sm leading-[1.4] font-semibold">逐轮指标</h3>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      每一轮的验证和测试指标，是本轮开始时服务端下发的全局模型在各客户端自己的数据集上的平均值；最终模型的指标见结果。
                    </p>
                    <div className="grid gap-4 xl:grid-cols-2">
                      {charts.map((chart) => (
                        <ChartFrame key={chart.id}>
                          <ChartView chart={chart} />
                        </ChartFrame>
                      ))}
                    </div>
                  </div>
                )}
                {succeededNextSteps && (
                  <NextStep
                    title="训练权重已自动登记，可直接用于后续任务。"
                    actions={
                      <>
                        <Button asChild size="sm">
                          <Link to={`/weights?source_experiment_id=${encodeURIComponent(row.id)}`}>
                            查看权重
                          </Link>
                        </Button>
                        <Button asChild size="sm" variant="outline">
                          <Link
                            to={`/experiments/new?task=finetune&checkpoint=${encodeURIComponent(row.checkpoint_id ?? "")}`}
                          >
                            新建微调
                          </Link>
                        </Button>
                        <Button asChild size="sm" variant="outline">
                          <Link
                            to={`/experiments/new?task=evaluate&checkpoint=${encodeURIComponent(row.checkpoint_id ?? "")}`}
                          >
                            新建评估
                          </Link>
                        </Button>
                        <Button asChild size="sm" variant="outline">
                          <Link to={`/analysis/single-model?experiment=${encodeURIComponent(row.id)}`}>
                            单模型预测
                          </Link>
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="outline" size="sm" disabled={exportModel.isPending}>
                              {exportModel.isPending ? (
                                <Loader2 className="animate-spin" aria-hidden="true" />
                              ) : (
                                <Download aria-hidden="true" />
                              )}
                              导出模型
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-36">
                            <DropdownMenuItem onSelect={() => exportModel.mutate("fp32")}>
                              ONNX · FP32
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => exportModel.mutate("fp16")}>
                              ONNX · FP16
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => exportModel.mutate("int8")}>
                              ONNX · INT8
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </>
                    }
                  />
                )}
                {result.isPending && row.state !== "draft" && !terminal.has(row.state) ? (
                  <p className="text-sm text-muted-foreground">训练进行中，结果将在任务结束后生成。</p>
                ) : result.data?.available ? (
                  <>
                    {result.data.warnings.length > 0 && (
                      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-warning">
                        {result.data.warnings.map((warning) => (
                          <li key={warning}>{warning}</li>
                        ))}
                      </ul>
                    )}
                    {result.data.metrics.length ? (
                      <div className="overflow-hidden rounded-lg border border-border">
                        <Table>
                          <TableHeader>
                            <TableRow className="hover:bg-transparent">
                              {["阶段", "指标", "轮次", "值"].map((head) => (
                                <TableHead key={head} numeric={head === "值"}>
                                  {head}
                                </TableHead>
                              ))}
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {result.data.metrics.map((metric) => (
                              <TableRow
                                key={`${metric.stage}-${metric.name}-${metric.epoch}-${metric.granularity}-${metric.value}-${metric.unit}`}
                              >
                                <TableCell>{metric.stage}</TableCell>
                                <TableCell>{metric.name}</TableCell>
                                <TableCell>{metric.epoch ?? "最终"}</TableCell>
                                <TableCell numeric className="font-mono text-xs">
                                  {metric.value ?? "—"}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground">结果文件中没有登记指标。</p>
                    )}
                    {federatedClients && <FederatedClientsTables data={federatedClients} />}
                    {result.data.predictions.length > 0 && (
                      <Collapsible open={predictionsOpen} onOpenChange={setPredictionsOpen}>
                        <CollapsibleTrigger asChild>
                          <Button variant="ghost" size="sm" className="self-start">
                            预测值（{result.data.predictions.length.toLocaleString()} 条）
                            <ChevronDown
                              className={cn("transition-transform", predictionsOpen && "rotate-180")}
                              aria-hidden="true"
                            />
                          </Button>
                        </CollapsibleTrigger>
                        <CollapsibleContent className="mt-2 flex flex-col gap-2">
                          <div className="overflow-hidden rounded-lg border border-border">
                            <Table>
                              <TableHeader>
                                <TableRow className="hover:bg-transparent">
                                  {["电池", "粒度", "预测值", "真实值"].map((head) => (
                                    <TableHead key={head}>{head}</TableHead>
                                  ))}
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {result.data.predictions.slice(0, 100).map((prediction) => (
                                  <TableRow
                                    key={`${prediction.battery_id}-${prediction.granularity}-${prediction.prediction}-${prediction.target}`}
                                  >
                                    <TableCell>{prediction.file_name}</TableCell>
                                    <TableCell>{prediction.granularity}</TableCell>
                                    <TableCell numeric className="font-mono text-xs">
                                      {prediction.prediction ?? "—"}
                                    </TableCell>
                                    <TableCell numeric className="font-mono text-xs">
                                      {prediction.target ?? "—"}
                                    </TableCell>
                                  </TableRow>
                                ))}
                              </TableBody>
                            </Table>
                          </div>
                          {result.data.predictions.length > 100 && (
                            <p className="text-xs text-muted-foreground">此处显示前 100 条。</p>
                          )}
                        </CollapsibleContent>
                      </Collapsible>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {result.data?.reason ?? "尚无可读取的结果。"}
                  </p>
                )}
              </Panel>
            </div>

            <aside className="flex min-w-0 flex-col gap-6">
              {artifacts.isPending ? (
                <Panel title="运行产物">
                  <Loading />
                </Panel>
              ) : artifacts.data?.length ? (
                <ExperimentArtifactTree
                  runs={runGroups}
                  onPreview={setPreviewArtifact}
                  onDownload={(artifact) => artifactDownload.mutate(artifact)}
                  downloadingId={artifactDownload.isPending ? artifactDownload.variables?.id : undefined}
                  onExport={(precision) => exportModel.mutate(precision)}
                  exportEnabled={row.state === "succeeded"}
                  exportPending={exportModel.isPending}
                />
              ) : (
                <Empty title="暂无运行产物">
                  <p className="text-sm text-muted-foreground">运行产生文件后会按运行归集到这里。</p>
                </Empty>
              )}

              <Section title="配置摘要">
                <Panel>
                  <LazyCodeEditor
                    ariaLabel="实验 YAML 配置只读预览"
                    fallbackHeight="320px"
                    height="320px"
                    language="yaml"
                    readOnly
                    value={row.config_text}
                  />
                </Panel>
              </Section>

              {!isFederated && (
                <Section title="数据集成员">
                  <Panel>
                    <LazyCodeEditor
                      ariaLabel="数据集成员 JSON 只读预览"
                      fallbackHeight="320px"
                      height="320px"
                      language="json"
                      readOnly
                      value={row.split_text}
                    />
                    <p className="mt-2 text-xs text-muted-foreground">
                      {partitions.map((part) => `${part}: ${row.split_counts[part] ?? 0}`).join(" · ")}
                    </p>
                  </Panel>
                </Section>
              )}
            </aside>
          </div>
        )
      )}
      {stopOpen && (
        <ConfirmDialog
          title="终止实验"
          description={
            <p>确定终止“{row?.name ?? "此实验"}”吗？正在运行的训练会停止，已产生的日志和产物会保留。</p>
          }
          confirmLabel="终止实验"
          pending={stop.isPending}
          error={stop.error}
          onConfirm={() => stop.mutate()}
          onClose={() => setStopOpen(false)}
        />
      )}
      {previewArtifact && artifactPreviewable && (
        <Modal
          title={previewArtifact.name}
          onClose={() => setPreviewArtifact(null)}
          extraWide
          footer={<Button onClick={() => setPreviewArtifact(null)}>关闭</Button>}
        >
          {artifactPreviewText.isPending ? (
            <Loading label="正在读取产物" />
          ) : artifactPreviewText.error ? (
            <ErrorNotice error={artifactPreviewText.error} />
          ) : (
            <LazyCodeEditor
              ariaLabel={`${previewArtifact.name} 只读预览`}
              fallbackHeight="min(68vh, 760px)"
              height="min(68vh, 760px)"
              language={previewLanguage(previewArtifact.name)}
              readOnly
              value={artifactPreviewText.data ?? ""}
            />
          )}
        </Modal>
      )}
    </PageShell>
  )
}
