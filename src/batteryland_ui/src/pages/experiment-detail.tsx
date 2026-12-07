import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertCircle, ChevronDown, Download, Loader2, Square } from "lucide-react"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { api, download } from "../api/client"
import type { Artifact, Experiment } from "../api/types"
import { Empty, ErrorNotice, Loading, Modal, PageHeader, StateTag } from "../components/common"
import { ExperimentArtifactTree } from "../components/experiment-artifact-tree"
import { LazyCodeEditor } from "../components/lazy-code-editor"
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
import { groupArtifacts, isTextPreviewable, previewLanguage } from "../lib/artifact-tree"
import {
  type FederatedClientsFile,
  type FederatedRoundMetrics,
  parseFederatedClients,
} from "../lib/federated"
import { date, partitions } from "../lib/format"
import { cn } from "../lib/utils"

const activeStates = new Set(["queued", "starting", "running", "stopping"])
const terminal = new Set(["succeeded", "failed", "stopped", "cancelled", "needs_reconciliation"])

function metricText(value: number | null): string {
  return value === null ? "—" : value.toLocaleString("zh-CN", { maximumFractionDigits: 4 })
}

/** The best and the last round's per-client metrics, when the run wrote them. */
function FederatedClientsTables({ data }: { data: FederatedClientsFile }) {
  const rounds: Array<{ key: string; title: string; round: FederatedRoundMetrics }> = []
  if (data.best) {
    rounds.push({
      key: "best",
      title: `最佳轮次${data.best.round === null ? "" : `（第 ${data.best.round} 轮）`}`,
      round: data.best,
    })
  }
  if (data.last) {
    rounds.push({
      key: "last",
      title: `最后一轮${data.last.round === null ? "" : `（第 ${data.last.round} 轮）`}`,
      round: data.last,
    })
  }
  const numericHeads = new Set(["样本", "训练损失", "MAPE", "Acc@15%", "RMSE"])
  return (
    <div className="flex flex-col gap-3">
      {rounds.map(({ key, title, round }) => (
        <div key={key} className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">{title}</h3>
          <div className="overflow-hidden rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  {["客户端", "样本", "训练损失", "MAPE", "Acc@15%", "RMSE"].map((head) => (
                    <TableHead
                      key={head}
                      className={cn(
                        "h-9 bg-muted/40 px-3 text-xs text-muted-foreground",
                        numericHeads.has(head) && "text-right",
                      )}
                    >
                      {head}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {round.clients.map((client) => (
                  <TableRow key={client.name}>
                    <TableCell className="px-3 py-2">{client.name}</TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {client.samples === null ? "—" : client.samples.toLocaleString()}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right font-mono text-[12px] tabular-nums">
                      {metricText(client.loss)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right font-mono text-[12px] tabular-nums">
                      {metricText(client.mape)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right font-mono text-[12px] tabular-nums">
                      {metricText(client.acc15)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right font-mono text-[12px] tabular-nums">
                      {metricText(client.rmse)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      ))}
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

export default function ExperimentDetailPage() {
  const { id = "" } = useParams()
  const client = useQueryClient()
  const navigate = useNavigate()
  const [stream, setStream] = useState<"train" | "console">("console")
  const [cursor, setCursor] = useState<string | undefined>()
  const [logText, setLogText] = useState("")
  const [previewArtifact, setPreviewArtifact] = useState<Artifact | null>(null)
  const [predictionsOpen, setPredictionsOpen] = useState(false)
  const [stopOpen, setStopOpen] = useState(false)
  const logRef = useRef<HTMLPreElement>(null)
  const experiment = useQuery({
    queryKey: ["experiment", id],
    queryFn: ({ signal }) => api.experiment(id, signal),
  })
  const status = useQuery({
    queryKey: ["experiment-status", id],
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
    queryKey: ["result", id],
    queryFn: ({ signal }) => api.results(id, signal),
    enabled: terminal.has(state),
    refetchInterval: false,
  })
  const artifacts = useQuery({
    queryKey: ["artifacts", id],
    queryFn: ({ signal }) => api.artifacts(id, signal),
    enabled: Boolean(experiment.data),
  })
  const checkpoint = useQuery({
    queryKey: ["checkpoint", row?.checkpoint_id],
    queryFn: ({ signal }) => api.checkpoint(row?.checkpoint_id ?? "", signal),
    enabled: Boolean(row?.checkpoint_id),
  })
  const federatedSplit = useQuery({
    queryKey: ["federated-split", row?.federated_split_id],
    queryFn: ({ signal }) => api.federatedSplit(row?.federated_split_id ?? "", signal),
    enabled: Boolean(row?.federated_split_id),
  })
  const clientsArtifact = (artifacts.data ?? []).find((item) => item.name === "federated_clients.json")
  const clientsFile = useQuery({
    queryKey: ["artifact-preview", clientsArtifact?.id],
    queryFn: ({ signal }) => api.artifactText(clientsArtifact?.id ?? "", signal),
    enabled: Boolean(clientsArtifact),
  })
  const federatedClients = useMemo(() => parseFederatedClients(clientsFile.data), [clientsFile.data])
  useEffect(() => {
    if (status.data && terminal.has(status.data.state)) {
      void client.invalidateQueries({ queryKey: ["artifacts", id] })
    }
  }, [client, id, status.data])
  const artifactPreviewable = previewArtifact ? isTextPreviewable(previewArtifact.name) : false
  const artifactPreviewText = useQuery({
    queryKey: ["artifact-preview", previewArtifact?.id],
    queryFn: ({ signal }) => api.artifactText(previewArtifact?.id ?? "", signal),
    enabled: Boolean(previewArtifact) && artifactPreviewable,
  })
  const logs = useQuery({
    queryKey: ["logs", id, stream, cursor],
    queryFn: ({ signal }) => api.logs(id, stream, cursor, signal),
    enabled: Boolean(state && state !== "draft" && state !== "cancelled"),
    refetchInterval: (query) => (terminal.has(query.state.data?.state ?? "") ? false : 1500),
  })
  // Log data is scoped to the selected experiment and stream; reset it when either key changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: this effect resets state on identity change.
  useEffect(() => {
    setCursor(undefined)
    setLogText("")
  }, [stream, id])
  useEffect(() => {
    if (!logs.data) return
    if (logs.data.text) setLogText((old) => (old + logs.data.text).slice(-500_000))
    if (logs.data.next_cursor !== cursor) setCursor(logs.data.next_cursor)
  }, [logs.data, cursor])
  // Scroll after appended text; the ref's scrollHeight is the only value needed in the effect.
  // biome-ignore lint/correctness/useExhaustiveDependencies: logText signals a new rendered chunk.
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
  }, [logText])
  async function updateRun(response: Experiment) {
    const statusKey = ["experiment-status", id]
    await client.cancelQueries({ queryKey: statusKey })
    client.setQueryData(statusKey, {
      id: response.id,
      state: response.state,
      revision: response.revision,
      resolved_device: response.resolved_device,
      actual_device: response.actual_device,
      actual_gpu_uuid: response.actual_gpu_uuid,
    })
    client.setQueryData(["experiment", id], response)
    void client.invalidateQueries({ queryKey: ["experiments"] })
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
  const metadata: Array<{ label: string; content: ReactNode }> = row
    ? [
        {
          label: "实验 ID",
          content: <code className="font-mono text-[11px] break-all">{row.experiment_id}</code>,
        },
        { label: "创建时间", content: date(row.created_at) },
        {
          label: row.federated_split_id ? "联邦划分" : "数据集",
          content: row.federated_split_id ? (
            <span>
              <Link
                to={`/data/federated?open=${encodeURIComponent(row.federated_split_id)}`}
                className="text-primary hover:underline"
              >
                {federatedSplit.data?.name ?? row.federated_split_id}
              </Link>
              {federatedSplit.data && (
                <span className="text-muted-foreground">
                  {" · "}
                  {federatedSplit.data.dataset} · {federatedSplit.data.counts.clients} 个客户端
                </span>
              )}
            </span>
          ) : row.split_id ? (
            <Link to={`/data?view=datasets&open=${row.split_id}`} className="text-primary hover:underline">
              {row.split_id} · v{row.split_version}
            </Link>
          ) : (
            "—"
          ),
        },
        { label: "训练集", content: row.split_counts.train?.toLocaleString() ?? "—" },
        { label: "验证集", content: row.split_counts.val?.toLocaleString() ?? "—" },
        { label: "测试集", content: row.split_counts.test?.toLocaleString() ?? "—" },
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
    <div className="ui-root">
      <PageHeader
        title={row?.name ?? "实验详情"}
        description={
          row
            ? row.state === "draft"
              ? `配置版本 v${row.version}`
              : `配置版本 v${row.version}；运行过的实验配置只读，如需调整请新建实验。`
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
            {row?.state === "succeeded" && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" disabled={exportModel.isPending}>
                    {exportModel.isPending ? (
                      <Loader2 className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Download aria-hidden="true" />
                    )}
                    导出模型
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-36">
                  <DropdownMenuItem onSelect={() => exportModel.mutate("fp32")}>ONNX · FP32</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => exportModel.mutate("fp16")}>ONNX · FP16</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => exportModel.mutate("int8")}>ONNX · INT8</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <Button variant="outline" onClick={() => navigate("/experiments")}>
              返回列表
            </Button>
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
        <Alert className="mb-4 border-warning/30 bg-warning/10 text-warning">
          <AlertCircle aria-hidden="true" />
          <AlertDescription className="text-current">
            当前配置暂不能提交运行，请重新校验并补齐权重或数据集。
          </AlertDescription>
        </Alert>
      )}
      {experiment.isPending ? (
        <Loading />
      ) : (
        row && (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
            <div className="flex min-w-0 flex-col gap-6">
              <section className="overflow-hidden rounded-lg border border-border">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-3">
                  <h2 className="text-base font-semibold">运行信息</h2>
                  <StateTag state={row.state} />
                </div>
                <div className="p-4">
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
                  <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                    {metadata.map((item) => (
                      <div key={item.label} className="min-w-0">
                        <dt className="text-xs text-muted-foreground">{item.label}</dt>
                        <dd className="mt-1 text-[13px] break-words">{item.content}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              </section>

              <section className="overflow-hidden rounded-lg border border-border">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-3">
                  <h2 className="text-base font-semibold">运行日志</h2>
                  <fieldset className="flex min-w-0 items-center rounded-lg border border-border bg-muted/40 p-0.5">
                    <legend className="sr-only">日志流</legend>
                    <Button
                      size="xs"
                      variant={stream === "console" ? "secondary" : "ghost"}
                      aria-pressed={stream === "console"}
                      onClick={() => setStream("console")}
                    >
                      控制台
                    </Button>
                    <Button
                      size="xs"
                      variant={stream === "train" ? "secondary" : "ghost"}
                      aria-pressed={stream === "train"}
                      onClick={() => setStream("train")}
                    >
                      训练输出
                    </Button>
                  </fieldset>
                </div>
                <div className="p-4">
                  {row.state === "draft" ? (
                    <p className="text-sm text-muted-foreground">提交训练后可在此查看日志。</p>
                  ) : logs.isPending && !logText ? (
                    <Loading label="等待训练日志" />
                  ) : (
                    <pre
                      ref={logRef}
                      className="max-h-[520px] min-h-[200px] overflow-auto rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs leading-relaxed whitespace-pre"
                    >
                      {logText ? displayLogText(logText) : "暂无日志输出。"}
                    </pre>
                  )}
                </div>
              </section>

              <section className="overflow-hidden rounded-lg border border-border">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-3">
                  <h2 className="text-base font-semibold">实验结果</h2>
                  <span className="flex items-center gap-3">
                    {row.federated_split_id && result.data?.available && (
                      <Link
                        to={`/weights?q=${encodeURIComponent(row.name)}`}
                        className="text-xs text-primary hover:underline"
                      >
                        轮次权重
                      </Link>
                    )}
                    <span className="text-xs text-muted-foreground">
                      {result.data?.available ? `结果版本 v${result.data.version}` : "运行结束后读取"}
                    </span>
                  </span>
                </div>
                <div className="flex flex-col gap-4 p-4">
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
                                  <TableHead
                                    key={head}
                                    className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground"
                                  >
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
                                  <TableCell className="px-3 py-2">{metric.stage}</TableCell>
                                  <TableCell className="px-3 py-2">{metric.name}</TableCell>
                                  <TableCell className="px-3 py-2">{metric.epoch ?? "最终"}</TableCell>
                                  <TableCell className="px-3 py-2 font-mono text-[12px]">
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
                                      <TableHead
                                        key={head}
                                        className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground"
                                      >
                                        {head}
                                      </TableHead>
                                    ))}
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {result.data.predictions.slice(0, 100).map((prediction) => (
                                    <TableRow
                                      key={`${prediction.battery_id}-${prediction.granularity}-${prediction.prediction}-${prediction.target}`}
                                    >
                                      <TableCell className="px-3 py-2">{prediction.file_name}</TableCell>
                                      <TableCell className="px-3 py-2">{prediction.granularity}</TableCell>
                                      <TableCell className="px-3 py-2 font-mono text-[12px]">
                                        {prediction.prediction ?? "—"}
                                      </TableCell>
                                      <TableCell className="px-3 py-2 font-mono text-[12px]">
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
                </div>
              </section>
            </div>

            <aside className="flex min-w-0 flex-col gap-6">
              {artifacts.isPending ? (
                <section className="overflow-hidden rounded-lg border border-border">
                  <div className="border-b border-border bg-muted/40 px-4 py-3">
                    <h2 className="text-base font-semibold">运行产物</h2>
                  </div>
                  <Loading />
                </section>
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

              <section className="overflow-hidden rounded-lg border border-border">
                <div className="border-b border-border bg-muted/40 px-4 py-3">
                  <h2 className="text-base font-semibold">配置摘要</h2>
                </div>
                <div className="p-4">
                  <LazyCodeEditor
                    ariaLabel="实验 YAML 配置只读预览"
                    fallbackHeight="320px"
                    height="320px"
                    language="yaml"
                    readOnly
                    value={row.config_text}
                  />
                </div>
              </section>

              <section className="overflow-hidden rounded-lg border border-border">
                <div className="border-b border-border bg-muted/40 px-4 py-3">
                  <h2 className="text-base font-semibold">数据集成员</h2>
                </div>
                <div className="p-4">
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
                </div>
              </section>
            </aside>
          </div>
        )
      )}
      {stopOpen && (
        <Modal
          title="终止实验"
          onClose={() => {
            if (!stop.isPending) setStopOpen(false)
          }}
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" disabled={stop.isPending} onClick={() => setStopOpen(false)}>
                取消
              </Button>
              <Button variant="destructive" disabled={stop.isPending} onClick={() => stop.mutate()}>
                {stop.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                终止实验
              </Button>
            </div>
          }
        >
          <p>确定终止“{row?.name ?? "此实验"}”吗？正在运行的训练会停止，已产生的日志和产物会保留。</p>
          <ErrorNotice error={stop.error} />
        </Modal>
      )}
      {previewArtifact && artifactPreviewable && (
        <Modal
          title={previewArtifact.name}
          onClose={() => setPreviewArtifact(null)}
          extraWide
          footer={
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-muted-foreground">只读预览 · 不会修改产物</span>
              <Button onClick={() => setPreviewArtifact(null)}>关闭</Button>
            </div>
          }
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
    </div>
  )
}
