import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, ArrowRight, BrainCircuit, ChevronDown, Download, Loader2, Waves } from "lucide-react"
import { useEffect, useId, useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Separator } from "@/components/ui/separator"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api } from "../api/client"
import type {
  DomainShiftAnalysis,
  DomainShiftCacheStatus,
  DomainShiftConfig,
  DomainShiftDistribution,
  DomainShiftFeatureSource,
  DomainShiftJob,
  DomainShiftModelOption,
} from "../api/types"
import { ChartView, type ViewChart } from "../components/chart-view"
import { Empty, ErrorNotice, Loading, PageHeader } from "../components/common"
import { ModelEmbeddingResults } from "../features/domain-shift/model-embedding"
import { cn } from "../lib/utils"

type FeatureSpace = "physical" | "model"
type SourceOption = { id: string; name: string; available_battery_count: number }

const analysisDefaults = {
  stride: 1,
  max_cycles: 200,
  minimum_coverage: 0.5,
  feature_groups: [],
  excluded_features: [],
  seed: 42,
  points_per_dataset: 3000,
  pca_fit: "all",
} satisfies Omit<DomainShiftConfig, "source_ids" | "target_ids" | "level">

const modelProjectionDefaults = {
  projection_method: "tsne",
  pool_dim: 64,
  pca_dim: 50,
  tsne_perplexity: 30,
  tsne_iterations: 1000,
} satisfies Pick<
  DomainShiftConfig,
  "projection_method" | "pool_dim" | "pca_dim" | "tsne_perplexity" | "tsne_iterations"
>

export default function DomainShiftPage() {
  const [featureSpace, setFeatureSpace] = useState<FeatureSpace | null>(null)
  return (
    <div className="ui-root">
      {featureSpace ? (
        <FeatureAnalysis featureSpace={featureSpace} onBack={() => setFeatureSpace(null)} />
      ) : (
        <FeatureChoice onSelect={setFeatureSpace} />
      )}
    </div>
  )
}

function FeatureChoice({ onSelect }: { onSelect: (space: FeatureSpace) => void }) {
  return (
    <>
      <PageHeader title="电池域差异分析" description="选择要比较的特征类型，分析完成后可返回这里继续选择。" />
      <section className="grid max-w-4xl gap-4 md:grid-cols-2" aria-label="选择特征类型">
        <article className="flex flex-col gap-4 rounded-lg border border-border bg-card p-5">
          <div className="flex items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <Waves className="size-5" aria-hidden="true" />
            </span>
            <h2 className="text-base font-semibold">物理特征分析</h2>
          </div>
          <p className="flex-1 text-sm leading-relaxed text-muted-foreground">
            比较源域和目标域的电压、温度、倍率、曲线形状等统计与物理机理特征。
          </p>
          <Button className="self-start" onClick={() => onSelect("physical")}>
            物理特征
            <ArrowRight aria-hidden="true" />
          </Button>
        </article>
        <article className="flex flex-col gap-4 rounded-lg border border-border bg-card p-5">
          <div className="flex items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <BrainCircuit className="size-5" aria-hidden="true" />
            </span>
            <h2 className="text-base font-semibold">模型特征分析</h2>
          </div>
          <p className="flex-1 text-sm leading-relaxed text-muted-foreground">
            选择已完成实验权重，比较模型提取的特征，查看特征可视化与电池匹配。
          </p>
          <Button className="self-start" onClick={() => onSelect("model")}>
            模型特征
            <ArrowRight aria-hidden="true" />
          </Button>
        </article>
      </section>
    </>
  )
}

function FeatureAnalysis({ featureSpace, onBack }: { featureSpace: FeatureSpace; onBack: () => void }) {
  const queryClient = useQueryClient()
  const sources = useQuery({ queryKey: ["sources"], queryFn: ({ signal }) => api.sources(signal) })
  const models = useQuery({
    queryKey: ["domain-shift-models"],
    queryFn: ({ signal }) => api.domainShiftModels(signal),
    enabled: featureSpace === "model",
  })
  const [sourceIds, setSourceIds] = useState<string[]>([])
  const [targetIds, setTargetIds] = useState<string[]>([])
  const [experimentId, setExperimentId] = useState("")
  const [checkpointId, setCheckpointId] = useState("")
  const [stride, setStride] = useState(analysisDefaults.stride)
  const [maxCycles, setMaxCycles] = useState(analysisDefaults.max_cycles)
  const [level, setLevel] = useState<"cycle" | "cell">(featureSpace === "model" ? "cell" : "cycle")
  const [minimumCoverage, setMinimumCoverage] = useState(analysisDefaults.minimum_coverage)
  const [projectionMethod, setProjectionMethod] = useState<"tsne" | "pca">("tsne")
  const [poolDim, setPoolDim] = useState(modelProjectionDefaults.pool_dim)
  const [pcaDim, setPcaDim] = useState(modelProjectionDefaults.pca_dim)
  const [perplexity, setPerplexity] = useState(modelProjectionDefaults.tsne_perplexity)
  const strideValid = Number.isInteger(stride) && stride >= 1 && stride <= 100
  const maxCyclesValid = Number.isInteger(maxCycles) && maxCycles >= 0 && maxCycles <= 10000
  const coverageValid = Number.isFinite(minimumCoverage) && minimumCoverage >= 0 && minimumCoverage <= 1
  const poolValid = Number.isInteger(poolDim) && poolDim >= 0 && poolDim !== 1 && poolDim <= 4096
  const pcaDimValid = Number.isInteger(pcaDim) && pcaDim >= 2 && pcaDim <= 256
  const perplexityValid = Number.isFinite(perplexity) && perplexity >= 1 && perplexity <= 100
  const settingsValid =
    strideValid &&
    maxCyclesValid &&
    (featureSpace === "physical"
      ? coverageValid
      : poolValid && (projectionMethod === "pca" || (pcaDimValid && perplexityValid)))
  const selectedModel = models.data?.find((item) => item.experiment_id === experimentId)
  const availableCheckpoints = selectedModel?.checkpoints.filter((item) => item.supported) ?? []
  const selectedCheckpoint =
    availableCheckpoints.find((item) => item.id === checkpointId) ??
    availableCheckpoints[0] ??
    selectedModel?.checkpoints[0]
  const modelReady = featureSpace === "physical" || Boolean(selectedCheckpoint?.supported)
  const context = useMemo<DomainShiftFeatureSource>(
    () => ({
      feature_space: featureSpace,
      model:
        featureSpace === "model"
          ? {
              experiment_id: selectedModel?.experiment_id ?? "",
              checkpoint_id: selectedCheckpoint?.id ?? "",
              layer: "embedding",
            }
          : null,
    }),
    [featureSpace, selectedModel?.experiment_id, selectedCheckpoint?.id],
  )
  const selected = useMemo(() => [...new Set([...sourceIds, ...targetIds])], [sourceIds, targetIds])
  const config = useMemo<DomainShiftConfig>(
    () => ({
      ...analysisDefaults,
      ...context,
      source_ids: sourceIds,
      target_ids: targetIds,
      stride,
      max_cycles: maxCycles,
      level,
      ...(featureSpace === "model"
        ? {
            ...modelProjectionDefaults,
            projection_method: projectionMethod,
            pool_dim: poolDim,
            pca_dim: projectionMethod === "tsne" ? pcaDim : modelProjectionDefaults.pca_dim,
            tsne_perplexity:
              projectionMethod === "tsne" ? perplexity : modelProjectionDefaults.tsne_perplexity,
          }
        : { minimum_coverage: minimumCoverage }),
    }),
    [
      context,
      sourceIds,
      targetIds,
      featureSpace,
      stride,
      maxCycles,
      level,
      minimumCoverage,
      projectionMethod,
      poolDim,
      pcaDim,
      perplexity,
    ],
  )
  const cache = useQuery({
    queryKey: ["domain-shift-cache", selected, stride, context],
    queryFn: () => api.domainShiftCacheStatus(selected, stride, context),
    enabled: selected.length > 0 && modelReady && strideValid,
  })
  const buildKey = JSON.stringify({ context, selected, stride })
  const [activeJob, setActiveJob] = useState<{ id: string; key: string } | null>(null)
  const jobId = activeJob?.key === buildKey ? activeJob.id : ""
  const build = useMutation({
    mutationFn: (_requestKey: string) => api.startDomainShiftBuild(selected, stride, 4, context),
    onSuccess: (job, requestKey) => {
      if (requestKey === buildKey) setActiveJob({ id: job.id, key: requestKey })
    },
  })
  const job = useQuery({
    queryKey: ["domain-shift-job", jobId],
    queryFn: ({ signal }) => api.domainShiftJob(jobId, signal),
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      const state = query.state.data?.state
      return state && ["completed", "completed_with_errors", "failed"].includes(state) ? false : 1000
    },
  })
  useEffect(() => {
    if (job.data && ["completed", "completed_with_errors"].includes(job.data.state)) {
      void queryClient.invalidateQueries({ queryKey: ["domain-shift-cache"] })
    }
  }, [job.data, queryClient])
  const analyze = useMutation({
    mutationFn: (body: DomainShiftConfig) => api.domainShiftAnalysis(body),
  })
  const result = JSON.stringify(analyze.variables) === JSON.stringify(config) ? analyze.data : undefined
  const jobRunning = Boolean(job.data && ["queued", "running"].includes(job.data.state))
  const ready = Boolean(
    modelReady &&
      settingsValid &&
      sourceIds.length &&
      targetIds.length &&
      cache.data?.missing_files === 0 &&
      !jobRunning,
  )
  const error =
    sources.error ??
    (featureSpace === "model" ? models.error : null) ??
    cache.error ??
    build.error ??
    job.error ??
    analyze.error
  const hint =
    !sourceIds.length || !targetIds.length
      ? "请选择源域和目标域数据集。"
      : !modelReady
        ? "请选择可用的模型权重。"
        : !settingsValid
          ? "请先修正参数。"
          : ""

  return (
    <>
      <PageHeader
        title={featureSpace === "model" ? "模型特征对比与可视化" : "物理特征对比"}
        description={
          featureSpace === "model"
            ? "加载已完成实验的模型权重，对比源域和目标域的模型特征。"
            : "比较源域和目标域的统计与物理机理特征，查看特征差异和分布。"
        }
        actions={
          <Button variant="outline" onClick={onBack}>
            <ArrowLeft aria-hidden="true" />
            返回特征选择
          </Button>
        }
      />
      <ErrorNotice error={error} />
      {sources.isPending ? (
        <Loading />
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[360px_minmax(0,1fr)]">
          <aside className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-base font-semibold">分析设置</h2>
              <span className="text-xs text-muted-foreground">源域和目标域均可多选</span>
            </div>
            {featureSpace === "model" && (
              <>
                <ModelSource
                  models={models}
                  selectedModel={selectedModel}
                  selectedCheckpoint={selectedCheckpoint}
                  availableCheckpoints={availableCheckpoints}
                  onExperimentChange={(value) => {
                    setExperimentId(value)
                    setCheckpointId("")
                  }}
                  onCheckpointChange={setCheckpointId}
                />
                <Separator />
              </>
            )}
            <section className="flex flex-col gap-3" aria-labelledby="ds-data-title">
              <div className="flex items-baseline justify-between gap-2">
                <h3 id="ds-data-title" className="text-sm font-semibold">
                  数据集
                </h3>
                <span className="text-xs text-muted-foreground">{selected.length} 个已选</span>
              </div>
              <Field aria-label="源域数据集">
                <FieldLabel>源域数据集</FieldLabel>
                <DatasetChecklist
                  items={sources.data?.items ?? []}
                  selected={sourceIds}
                  blocked={targetIds}
                  onChange={setSourceIds}
                />
              </Field>
              <Field aria-label="目标域数据集">
                <FieldLabel>目标域数据集</FieldLabel>
                <DatasetChecklist
                  items={sources.data?.items ?? []}
                  selected={targetIds}
                  blocked={sourceIds}
                  onChange={setTargetIds}
                />
              </Field>
            </section>
            <Separator />
            <section className="flex flex-col gap-3" aria-labelledby="ds-sampling-title">
              <h3 id="ds-sampling-title" className="text-sm font-semibold">
                采样与分析
              </h3>
              <FieldGroup className="gap-3">
                <div className="grid grid-cols-2 gap-3">
                  <Field>
                    <FieldLabel htmlFor="ds-stride">采样步长</FieldLabel>
                    <Input
                      id="ds-stride"
                      aria-label="采样步长"
                      aria-invalid={!strideValid}
                      type="number"
                      min={1}
                      max={100}
                      step={1}
                      value={Number.isFinite(stride) ? stride : ""}
                      onChange={(event) => setStride(event.target.valueAsNumber)}
                    />
                    <FieldDescription className="text-xs">
                      每 N 个{featureSpace === "model" ? "窗口" : "循环"}取 1，1 表示全部。
                    </FieldDescription>
                    {!strideValid && <FieldError>采样步长须为 1 到 100 的整数。</FieldError>}
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="ds-max-cycles">
                      {featureSpace === "model" ? "每电池最多窗口数" : "每电池最多循环数"}
                    </FieldLabel>
                    <Input
                      id="ds-max-cycles"
                      aria-label={featureSpace === "model" ? "每电池最多窗口数" : "每电池最多循环数"}
                      aria-invalid={!maxCyclesValid}
                      type="number"
                      min={0}
                      max={10000}
                      step={1}
                      value={Number.isFinite(maxCycles) ? maxCycles : ""}
                      onChange={(event) => setMaxCycles(event.target.valueAsNumber)}
                    />
                    <FieldDescription className="text-xs">超过上限时均匀抽样；0 表示不限。</FieldDescription>
                    {!maxCyclesValid && <FieldError>样本上限须为 0 到 10000 的整数。</FieldError>}
                  </Field>
                </div>
                <Field>
                  <FieldLabel htmlFor="ds-level">分析粒度</FieldLabel>
                  <NativeSelect
                    id="ds-level"
                    aria-label="分析粒度"
                    className="w-full"
                    value={level}
                    onChange={(event) => setLevel(event.target.value as "cycle" | "cell")}
                  >
                    <NativeSelectOption value="cycle">
                      {featureSpace === "model" ? "窗口级" : "循环级"}
                    </NativeSelectOption>
                    <NativeSelectOption value="cell">
                      {featureSpace === "model" ? "电池级（窗口特征取均值）" : "电池级（循环特征取中位数）"}
                    </NativeSelectOption>
                  </NativeSelect>
                </Field>
              </FieldGroup>
              <Collapsible defaultOpen className="rounded-lg border border-border">
                <CollapsibleTrigger className="group flex w-full items-center justify-between gap-2 px-3 py-2 text-sm font-medium hover:bg-muted/50">
                  高级参数
                  <span className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                    通常保持默认
                    <ChevronDown
                      className="size-4 transition-transform group-data-[state=open]:rotate-180"
                      aria-hidden="true"
                    />
                  </span>
                </CollapsibleTrigger>
                <CollapsibleContent className="flex flex-col gap-3 border-t border-border p-3">
                  {featureSpace === "physical" ? (
                    <Field>
                      <FieldLabel htmlFor="ds-coverage">最低覆盖率</FieldLabel>
                      <Input
                        id="ds-coverage"
                        aria-label="最低覆盖率"
                        aria-invalid={!coverageValid}
                        type="number"
                        min={0}
                        max={1}
                        step={0.05}
                        value={Number.isFinite(minimumCoverage) ? minimumCoverage : ""}
                        onChange={(event) => setMinimumCoverage(event.target.valueAsNumber)}
                      />
                      <FieldDescription className="text-xs">
                        有效样本比例低于此值的特征会被剔除。
                      </FieldDescription>
                      {!coverageValid && <FieldError>最低覆盖率须在 0 到 1 之间。</FieldError>}
                    </Field>
                  ) : (
                    <FieldSet className="gap-3">
                      <FieldLegend variant="label">模型特征可视化</FieldLegend>
                      <Field>
                        <FieldLabel htmlFor="ds-projection">降维方法</FieldLabel>
                        <NativeSelect
                          id="ds-projection"
                          aria-label="降维方法"
                          className="w-full"
                          value={projectionMethod}
                          onChange={(event) => setProjectionMethod(event.target.value as "tsne" | "pca")}
                        >
                          <NativeSelectOption value="tsne">t-SNE（PCA 预降维）</NativeSelectOption>
                          <NativeSelectOption value="pca">PCA</NativeSelectOption>
                        </NativeSelect>
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="ds-pool">池化维度</FieldLabel>
                        <Input
                          id="ds-pool"
                          aria-label="池化维度"
                          aria-invalid={!poolValid}
                          type="number"
                          min={0}
                          max={4096}
                          step={1}
                          value={Number.isFinite(poolDim) ? poolDim : ""}
                          onChange={(event) => setPoolDim(event.target.valueAsNumber)}
                        />
                        <FieldDescription className="text-xs">
                          0 保留原始特征；同时影响投影和距离计算。
                        </FieldDescription>
                        {!poolValid && <FieldError>池化维度须为 0 或 2 到 4096 的整数。</FieldError>}
                      </Field>
                      {projectionMethod === "tsne" && (
                        <>
                          <Field>
                            <FieldLabel htmlFor="ds-pca-dim">PCA 预降维维度</FieldLabel>
                            <Input
                              id="ds-pca-dim"
                              aria-label="PCA 预降维维度"
                              aria-invalid={!pcaDimValid}
                              type="number"
                              min={2}
                              max={256}
                              step={1}
                              value={Number.isFinite(pcaDim) ? pcaDim : ""}
                              onChange={(event) => setPcaDim(event.target.valueAsNumber)}
                            />
                            <FieldDescription className="text-xs">
                              控制进入 t-SNE 的维度，实际值会按样本量调整。
                            </FieldDescription>
                            {!pcaDimValid && <FieldError>PCA 预降维维度须为 2 到 256 的整数。</FieldError>}
                          </Field>
                          <Field>
                            <FieldLabel htmlFor="ds-perplexity">Perplexity</FieldLabel>
                            <Input
                              id="ds-perplexity"
                              aria-label="Perplexity"
                              aria-invalid={!perplexityValid}
                              type="number"
                              min={1}
                              max={100}
                              value={Number.isFinite(perplexity) ? perplexity : ""}
                              onChange={(event) => setPerplexity(event.target.valueAsNumber)}
                            />
                            <FieldDescription className="text-xs">
                              控制 t-SNE 邻域尺度，样本不足时会自动降低。
                            </FieldDescription>
                            {!perplexityValid && <FieldError>Perplexity 须在 1 到 100 之间。</FieldError>}
                          </Field>
                        </>
                      )}
                      <p className="text-xs text-muted-foreground">
                        {level === "cell"
                          ? "每个点对应一块电池的窗口特征均值。"
                          : "每个点对应一个早期循环窗口。"}
                        距离摘要和电池匹配始终按每块电池的窗口特征均值计算。
                      </p>
                    </FieldSet>
                  )}
                </CollapsibleContent>
              </Collapsible>
            </section>
            {selected.length > 0 && modelReady && strideValid && (
              <CacheStatus cache={cache} job={job} jobRunning={jobRunning} />
            )}
            {cache.data?.missing_files ? (
              <Button
                className="w-full"
                disabled={build.isPending || !selected.length || !modelReady || !settingsValid || jobRunning}
                title={!settingsValid ? "请先修正参数。" : undefined}
                onClick={() => build.mutate(buildKey)}
              >
                {build.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                提取剩余 {cache.data.missing_files} 个文件的特征
              </Button>
            ) : (
              <>
                <Button
                  className="w-full"
                  disabled={!ready || analyze.isPending}
                  title={ready ? undefined : hint || "请等待特征缓存检查完成。"}
                  onClick={() => analyze.mutate(config)}
                >
                  {analyze.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                  开始分析
                </Button>
                {!ready && hint && <p className="text-center text-xs text-muted-foreground">{hint}</p>}
              </>
            )}
          </aside>
          <section className="min-w-0">
            {result ? (
              featureSpace === "model" ? (
                <ModelEmbeddingResults result={result} />
              ) : (
                <PhysicalFeatureResults result={result} config={config} />
              )
            ) : (
              <Empty
                title={
                  featureSpace === "model" ? "选择实验、源域和目标域后开始分析" : "选择源域和目标域后开始分析"
                }
              >
                <p className="text-sm text-muted-foreground">首次分析需要先提取特征；已有特征会自动复用。</p>
              </Empty>
            )}
          </section>
        </div>
      )}
    </>
  )
}

function ModelSource({
  models,
  selectedModel,
  selectedCheckpoint,
  availableCheckpoints,
  onExperimentChange,
  onCheckpointChange,
}: {
  models: { isPending: boolean; data?: DomainShiftModelOption[] }
  selectedModel: DomainShiftModelOption | undefined
  selectedCheckpoint: DomainShiftModelOption["checkpoints"][number] | undefined
  availableCheckpoints: DomainShiftModelOption["checkpoints"]
  onExperimentChange: (value: string) => void
  onCheckpointChange: (value: string) => void
}) {
  return (
    <section className="flex flex-col gap-3" aria-labelledby="ds-model-title">
      <h3 id="ds-model-title" className="text-sm font-semibold">
        模型权重
      </h3>
      <Field>
        <FieldLabel htmlFor="ds-experiment">已完成实验</FieldLabel>
        <NativeSelect
          id="ds-experiment"
          aria-label="已完成实验"
          className="w-full"
          value={selectedModel?.experiment_id ?? ""}
          disabled={models.isPending || !models.data?.length}
          onChange={(event) => onExperimentChange(event.target.value)}
        >
          <NativeSelectOption value="">
            {models.isPending ? "加载已完成实验…" : "选择实验"}
          </NativeSelectOption>
          {models.data?.map((item) => (
            <NativeSelectOption key={item.experiment_id} value={item.experiment_id}>
              {item.name}
              {item.model_type ? ` · ${item.model_type}` : ""}
              {` · ${item.experiment_id}`}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      {models.data?.length === 0 && (
        <p className="text-xs text-muted-foreground">暂无已完成实验，请先完成预训练并保存模型权重。</p>
      )}
      {availableCheckpoints.length > 1 && (
        <Field>
          <FieldLabel htmlFor="ds-checkpoint">权重文件</FieldLabel>
          <NativeSelect
            id="ds-checkpoint"
            aria-label="权重文件"
            className="w-full"
            value={selectedCheckpoint?.id ?? ""}
            onChange={(event) => onCheckpointChange(event.target.value)}
          >
            {availableCheckpoints.map((item) => (
              <NativeSelectOption key={item.id} value={item.id}>
                {item.name}
                {item.run_id ? ` · ${item.run_id}` : ""}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      )}
      {selectedCheckpoint && (
        <div className="flex flex-col gap-1 rounded-md border border-border bg-muted/30 p-2.5 text-xs">
          <p className="font-medium">权重：{selectedCheckpoint.name}</p>
          <p className="text-muted-foreground">运行编号：{selectedCheckpoint.run_id ?? "未登记运行编号"}</p>
          <p className="text-muted-foreground">
            权重路径：
            <code className="font-mono text-[11px] break-all">{selectedCheckpoint.relative_path}</code>
          </p>
        </div>
      )}
      {selectedCheckpoint?.reason && <p className="text-xs text-destructive">{selectedCheckpoint.reason}</p>}
      {selectedModel && selectedModel.checkpoints.length === 0 && (
        <p className="text-xs text-muted-foreground">该实验未找到完整权重文件，请先保存模型权重。</p>
      )}
    </section>
  )
}

function DatasetChecklist({
  items,
  selected,
  blocked,
  onChange,
}: {
  items: SourceOption[]
  selected: string[]
  blocked: string[]
  onChange: (ids: string[]) => void
}) {
  const available = items.filter((item) => !blocked.includes(item.id))
  const allSelected = available.length > 0 && available.every((item) => selected.includes(item.id))
  const prefix = useId().replaceAll(":", "")
  const toggle = (id: string, checked: boolean) =>
    onChange(checked ? [...new Set([...selected, id])] : selected.filter((item) => item !== id))

  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-2.5 py-1.5">
        <label htmlFor={`${prefix}-all`} className="flex cursor-pointer items-center gap-2 text-xs">
          <Checkbox
            id={`${prefix}-all`}
            checked={allSelected}
            disabled={!available.length}
            onChange={() => onChange(allSelected ? [] : available.map((item) => item.id))}
          />
          <span>全选</span>
        </label>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={!selected.length}
          onClick={() => onChange([])}
        >
          清空
        </Button>
      </div>
      <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto p-1">
        {items.map((item) => {
          const disabled = blocked.includes(item.id)
          return (
            <label
              key={item.id}
              htmlFor={`${prefix}-${item.id}`}
              className={cn(
                "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm",
                disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer hover:bg-muted",
              )}
            >
              <Checkbox
                id={`${prefix}-${item.id}`}
                checked={selected.includes(item.id)}
                disabled={disabled}
                onChange={(event) => toggle(item.id, event.target.checked)}
              />
              <span className="min-w-0 flex-1 truncate" title={item.name}>
                {item.name}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {item.available_battery_count} 个电池
              </span>
            </label>
          )
        })}
        {!items.length && <p className="px-2 py-3 text-xs text-muted-foreground">暂无可用数据集。</p>}
      </div>
    </div>
  )
}

function CacheStatus({
  cache,
  job,
  jobRunning,
}: {
  cache: { isPending: boolean; data?: DomainShiftCacheStatus }
  job: { data?: DomainShiftJob }
  jobRunning: boolean
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-[13px] font-semibold">特征缓存</strong>
        {cache.isPending ? (
          <span className="text-muted-foreground">正在检查…</span>
        ) : !cache.data ? (
          <span className="text-destructive">检查失败</span>
        ) : (
          <span className="text-muted-foreground">
            {cache.data.missing_files ? `还差 ${cache.data.missing_files} 个文件` : "已就绪"}
          </span>
        )}
      </div>
      {!cache.isPending && (
        <>
          <ul className="flex flex-col gap-1">
            {cache.data?.items.map((item) => (
              <li key={item.source_id} className="flex items-baseline justify-between gap-2">
                <span className="truncate">{item.name}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {item.cached_files}/{item.total_files}
                </span>
              </li>
            ))}
          </ul>
          {jobRunning && job.data && (
            <div
              role="progressbar"
              aria-label="特征提取进度"
              aria-valuemin={0}
              aria-valuemax={Math.max(job.data.total, 1)}
              aria-valuenow={job.data.done}
              className="h-1.5 overflow-hidden rounded-full bg-border"
            >
              <div
                className="h-full rounded-full bg-primary"
                style={{ width: `${Math.round((job.data.done / Math.max(job.data.total, 1)) * 100)}%` }}
              />
            </div>
          )}
          {job.data?.error && <p className="text-destructive">{job.data.error}</p>}
          {job.data?.failed.map(([sourceId, fileName, message]) => (
            <p key={`${sourceId}:${fileName}`} className="text-destructive">
              {sourceId}/{fileName}：{message}
            </p>
          ))}
        </>
      )}
    </div>
  )
}

type Tab = "overview" | "space" | "shift" | "distribution"

const number = (value: number | null | undefined, digits = 3) =>
  value === null || value === undefined || !Number.isFinite(value) ? "—" : value.toFixed(digits)

function downloadShiftCsv(rows: DomainShiftAnalysis["shift"]) {
  const header = [
    "特征名称",
    "特征分组",
    "源域均值",
    "目标域均值",
    "源域标准差",
    "目标域标准差",
    "归一化Wasserstein距离",
    "标准化均值差(SMD)",
    "源域样本数",
    "目标域样本数",
  ]
  const csvCell = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`
  const lines = rows.map((row) =>
    [
      row.feature,
      row.group,
      row.source_mean,
      row.target_mean,
      row.source_std,
      row.target_std,
      row.wd_norm,
      row.smd,
      row.n_source,
      row.n_target,
    ]
      .map(csvCell)
      .join(","),
  )
  const blob = new Blob(["\ufeff", [header.map(csvCell).join(","), ...lines].join("\n")], {
    type: "text/csv;charset=utf-8",
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = `电池域差异表-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

function pcaChart(result: DomainShiftAnalysis, colorBy: "dataset" | "domain"): ViewChart {
  const datasets = new Map<string, DomainShiftAnalysis["pca"]["points"]>()
  for (const point of result.pca.points) {
    const key = colorBy === "dataset" ? point.dataset_name : point.domain
    const values = datasets.get(key) ?? []
    values.push(point)
    datasets.set(key, values)
  }
  const variance = result.pca.explained_variance
  return {
    id: "domain-pca",
    title: `PCA：PC1 ${((variance[0] ?? 0) * 100).toFixed(1)}%，PC2 ${((variance[1] ?? 0) * 100).toFixed(1)}%`,
    kind: "scatter",
    x_axis: { label: "PC1", value_type: "number", unit: null },
    y_axis: { label: "PC2", value_type: "number", unit: null },
    series: [...datasets].map(([label, values]) => ({
      id: label,
      label,
      points: values.map((point) => ({ x: point.pc1, y: point.pc2 })),
    })),
    legendRight: true,
    pointSize: 5,
    warnings: [],
  }
}

function shiftChart(result: DomainShiftAnalysis): ViewChart {
  const rows = result.shift.slice(0, 15)
  const colors: Record<string, string> = {
    电压统计: "#0969da",
    温度: "#79c0ff",
    "倍率(C-rate)": "#ff3333",
    电压曲线形状: "#ff9da4",
    内阻: "#2cb1a1",
  }
  const groups = [...new Set(rows.map((row) => row.group))]
  return {
    id: "domain-shift-ranking",
    title: "整体：全部源域 vs 全部目标域",
    kind: "bar",
    x_axis: { label: "", value_type: "category", unit: null },
    y_axis: { label: "归一化 Wasserstein 距离", value_type: "number", unit: null },
    series: groups.map((group) => ({
      id: group,
      label: group,
      color: colors[group],
      points: rows.filter((row) => row.group === group).map((row) => ({ x: row.feature, y: row.wd_norm })),
    })),
    categories: rows.map((row) => row.feature),
    horizontal: true,
    legendRight: true,
    overlapBars: true,
    warnings: [],
  }
}

function distributionChart(result: DomainShiftDistribution): ViewChart {
  return {
    id: `distribution-${result.feature}`,
    title: `${result.feature} 分布`,
    kind: "bar",
    x_axis: { label: result.feature, value_type: "number", unit: null },
    y_axis: { label: "样本数", value_type: "number", unit: null },
    series: result.series.map((series) => ({
      id: series.key,
      label: series.label,
      points: series.points,
    })),
    legendRight: true,
    warnings: [],
  }
}

function distributionBoxChart(result: DomainShiftDistribution): ViewChart {
  return {
    id: `distribution-box-${result.feature}`,
    title: `${result.feature} 箱线图`,
    kind: "boxplot",
    x_axis: { label: "数据集", value_type: "category", unit: null },
    y_axis: { label: result.feature, value_type: "number", unit: null },
    series: result.box_statistics.map((row) => ({
      id: row.key,
      label: row.label,
      points: [],
      box: [row.min, row.q1, row.median, row.q3, row.max],
    })),
    staticLegendTopRight: true,
    warnings: [],
  }
}

function ChartBox({ chart }: { chart: ViewChart }) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-card p-4">
      <ChartView chart={chart} />
    </div>
  )
}

function PhysicalFeatureResults({
  result,
  config,
}: {
  result: DomainShiftAnalysis
  config: DomainShiftConfig
}) {
  const [tab, setTab] = useState<Tab>("overview")
  const [selectedFeature, setSelectedFeature] = useState("")
  const [distributionKind, setDistributionKind] = useState<"histogram" | "boxplot">("histogram")
  const [colorBy, setColorBy] = useState<"dataset" | "domain">("dataset")
  const [groupBy, setGroupBy] = useState<"dataset" | "domain">("dataset")
  const [bins, setBins] = useState(40)
  const [clip, setClip] = useState(true)
  const binsValid = Number.isInteger(bins) && bins >= 10 && bins <= 100
  const distributionBins = distributionKind === "histogram" ? bins : 40
  const feature = result.features.some((item) => item.name === selectedFeature)
    ? selectedFeature
    : (result.features[0]?.name ?? "")
  const distribution = useQuery({
    queryKey: ["domain-shift-distribution", config, feature, groupBy, distributionBins, clip],
    queryFn: () =>
      api.domainShiftDistribution({ ...config, feature, group_by: groupBy, bins: distributionBins, clip }),
    enabled: tab === "distribution" && Boolean(feature) && (distributionKind === "boxplot" || binsValid),
  })
  const tabs: [Tab, string][] = [
    ["overview", "数据概览"],
    ["space", "特征空间"],
    ["shift", "特征差异"],
    ["distribution", "单特征分布"],
  ]

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
      <TabsList variant="line" aria-label="物理特征分析结果" className="mb-4">
        {tabs.map(([value, label]) => (
          <TabsTrigger key={value} value={value} onClick={() => setTab(value)}>
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tab === "overview" && (
        <TabsContent value="overview" className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Metric label="源域数据集" value={result.summary.source_count} />
            <Metric label="目标域数据集" value={result.summary.target_count} />
            <Metric label="参与比较的特征" value={result.summary.feature_count} />
            <Metric label={`分析样本（${result.summary.sample_unit}）`} value={result.summary.sample_count} />
          </div>
          <div className="overflow-hidden rounded-lg border border-border">
            <Table className="min-w-[760px]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  {["数据集", "域", "电池数", "分析样本", "提取循环", "额定容量 Ah", "温度覆盖"].map(
                    (label) => (
                      <TableHead key={label} className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        {label}
                      </TableHead>
                    ),
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.datasets.map((row) => (
                  <TableRow key={row.source_id}>
                    <TableCell className="px-3 py-2">{row.name}</TableCell>
                    <TableCell className="px-3 py-2">{row.domain}</TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">{row.cells}</TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">{row.samples}</TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {row.extracted_cycles}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {row.nominal_capacity_range}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {row.temperature_coverage == null
                        ? "—"
                        : `${(row.temperature_coverage * 100).toFixed(1)}%`}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <p className="text-xs text-muted-foreground">
            温度覆盖低、额定容量差异大的数据集，其分布差异也可能受测量方式影响。
          </p>
          <Collapsible>
            <CollapsibleTrigger className="group inline-flex items-center gap-1 text-sm font-medium hover:text-primary">
              <ChevronDown
                className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
                aria-hidden="true"
              />
              被剔除的特征（{result.dropped_features.length}）
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-3">
              <div className="overflow-hidden rounded-lg border border-border">
                <Table className="min-w-[520px]">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        特征
                      </TableHead>
                      <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                        原因
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.dropped_features.map((row) => (
                      <TableRow key={row.feature}>
                        <TableCell className="px-3 py-2 font-mono text-xs">{row.feature}</TableCell>
                        <TableCell className="px-3 py-2 text-xs text-muted-foreground">
                          {row.reason}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </TabsContent>
      )}
      {tab === "space" && (
        <TabsContent value="space" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <Field className="w-52">
              <FieldLabel htmlFor="ds-color-by">PCA 着色</FieldLabel>
              <NativeSelect
                id="ds-color-by"
                aria-label="PCA 着色"
                className="w-full"
                value={colorBy}
                onChange={(event) => setColorBy(event.target.value as "dataset" | "domain")}
              >
                <NativeSelectOption value="dataset">按数据集</NativeSelectOption>
                <NativeSelectOption value="domain">按源域 / 目标域</NativeSelectOption>
              </NativeSelect>
            </Field>
          </div>
          <ChartBox chart={pcaChart(result, colorBy)} />
          <div className="grid gap-4 md:grid-cols-2">
            {Object.entries(result.pca.loadings).map(([component, rows]) => (
              <section key={component} className="flex flex-col gap-2">
                <h3 className="text-sm font-semibold">{component} 主要贡献特征</h3>
                <div className="overflow-hidden rounded-lg border border-border">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                          特征
                        </TableHead>
                        <TableHead className="h-9 bg-muted/40 px-3 text-right text-xs text-muted-foreground">
                          载荷
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((row) => (
                        <TableRow key={row.feature}>
                          <TableCell className="px-3 py-2 font-mono text-xs">{row.feature}</TableCell>
                          <TableCell className="px-3 py-2 text-right tabular-nums">
                            {number(row.loading, 4)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </section>
            ))}
          </div>
        </TabsContent>
      )}
      {tab === "shift" && (
        <TabsContent value="shift" className="flex flex-col gap-4">
          {result.shift.length > 0 ? (
            <ChartBox chart={shiftChart(result)} />
          ) : (
            <Empty title="暂无可比较的特征" />
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">特征差异明细</h3>
            <Button variant="outline" size="sm" onClick={() => downloadShiftCsv(result.shift)}>
              <Download aria-hidden="true" />
              下载差异表 CSV
            </Button>
          </div>
          <div className="overflow-hidden rounded-lg border border-border">
            <Table className="min-w-[1180px]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  {[
                    "特征名称",
                    "特征分组",
                    "源域均值",
                    "目标域均值",
                    "源域标准差",
                    "目标域标准差",
                    "归一化距离",
                    "标准化均值差",
                    "源域样本数",
                    "目标域样本数",
                  ].map((label, index) => (
                    <TableHead
                      key={label}
                      className={cn(
                        "h-9 bg-muted/40 px-3 text-xs text-muted-foreground",
                        index >= 2 && "text-right",
                      )}
                    >
                      {label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.shift.map((row) => (
                  <TableRow key={row.feature}>
                    <TableCell className="px-3 py-2 font-mono text-xs">{row.feature}</TableCell>
                    <TableCell className="px-3 py-2 text-xs text-muted-foreground">{row.group}</TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {number(row.source_mean, 4)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {number(row.target_mean, 4)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {number(row.source_std, 4)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {number(row.target_std, 4)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {number(row.wd_norm, 4)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">{number(row.smd, 4)}</TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">{row.n_source}</TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">{row.n_target}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <h3 className="text-sm font-semibold">数据集两两比较</h3>
          <div className="overflow-hidden rounded-lg border border-border">
            <Table className="min-w-[520px]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                    源域数据集
                  </TableHead>
                  <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                    目标域数据集
                  </TableHead>
                  <TableHead className="h-9 bg-muted/40 px-3 text-right text-xs text-muted-foreground">
                    平均距离
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.pairwise.map((row) => (
                  <TableRow key={`${row.source_id}:${row.target_id}`}>
                    <TableCell className="px-3 py-2">{row.source_name}</TableCell>
                    <TableCell className="px-3 py-2">{row.target_name}</TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {number(row.mean_distance)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </TabsContent>
      )}
      {tab === "distribution" && (
        <TabsContent value="distribution" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <Field className="min-w-[220px] flex-1">
              <FieldLabel htmlFor="ds-feature">特征</FieldLabel>
              <NativeSelect
                id="ds-feature"
                aria-label="单特征"
                className="w-full"
                value={feature}
                onChange={(event) => setSelectedFeature(event.target.value)}
                disabled={!result.features.length}
              >
                {result.features.map((item) => (
                  <NativeSelectOption key={item.name} value={item.name}>
                    {item.name} · {item.group}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field className="w-full sm:w-36">
              <FieldLabel htmlFor="ds-distribution-kind">图形</FieldLabel>
              <NativeSelect
                id="ds-distribution-kind"
                aria-label="分布图形"
                className="w-full"
                value={distributionKind}
                onChange={(event) => setDistributionKind(event.target.value as "histogram" | "boxplot")}
              >
                <NativeSelectOption value="histogram">直方图</NativeSelectOption>
                <NativeSelectOption value="boxplot">箱线图</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field className="w-full sm:w-40">
              <FieldLabel htmlFor="ds-group-by">分布分组</FieldLabel>
              <NativeSelect
                id="ds-group-by"
                aria-label="分布分组"
                className="w-full"
                value={groupBy}
                onChange={(event) => setGroupBy(event.target.value as "dataset" | "domain")}
              >
                <NativeSelectOption value="dataset">按数据集</NativeSelectOption>
                <NativeSelectOption value="domain">按源域 / 目标域</NativeSelectOption>
              </NativeSelect>
            </Field>
            {distributionKind === "histogram" && (
              <Field className="w-full sm:w-36">
                <FieldLabel htmlFor="ds-bins">直方图分箱数</FieldLabel>
                <Input
                  id="ds-bins"
                  aria-label="直方图分箱数"
                  aria-invalid={!binsValid}
                  type="number"
                  min={10}
                  max={100}
                  step={1}
                  value={Number.isFinite(bins) ? bins : ""}
                  onChange={(event) => setBins(event.target.valueAsNumber)}
                />
                {!binsValid && <FieldError>直方图分箱数须为 10 到 100 的整数。</FieldError>}
              </Field>
            )}
            <label htmlFor="ds-clip" className="flex h-8 items-center gap-2 text-sm">
              <Checkbox
                id="ds-clip"
                aria-label="裁剪极值"
                checked={clip}
                onChange={(event) => setClip(event.target.checked)}
              />
              裁剪极值
            </label>
          </div>
          <ErrorNotice error={distribution.error} />
          {!feature ? (
            <Empty title="暂无可查看分布的特征" />
          ) : distributionKind === "histogram" && !binsValid ? (
            <Empty title="请设置有效的直方图分箱数" />
          ) : distribution.isPending ? (
            <Loading />
          ) : distribution.data ? (
            <>
              <ChartBox
                chart={
                  distributionKind === "boxplot"
                    ? distributionBoxChart(distribution.data)
                    : distributionChart(distribution.data)
                }
              />
              <div className="overflow-hidden rounded-lg border border-border">
                <Table className="min-w-[720px]">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      {["数据集", "样本数", "均值", "标准差", "最小值", "中位数", "最大值"].map(
                        (label, index) => (
                          <TableHead
                            key={label}
                            className={cn(
                              "h-9 bg-muted/40 px-3 text-xs text-muted-foreground",
                              index > 0 && "text-right",
                            )}
                          >
                            {label}
                          </TableHead>
                        ),
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {distribution.data.statistics.map((row) => (
                      <TableRow key={row.source_id}>
                        <TableCell className="px-3 py-2">{row.name}</TableCell>
                        <TableCell className="px-3 py-2 text-right tabular-nums">{row.count}</TableCell>
                        <TableCell className="px-3 py-2 text-right tabular-nums">
                          {number(row.mean)}
                        </TableCell>
                        <TableCell className="px-3 py-2 text-right tabular-nums">{number(row.std)}</TableCell>
                        <TableCell className="px-3 py-2 text-right tabular-nums">{number(row.min)}</TableCell>
                        <TableCell className="px-3 py-2 text-right tabular-nums">
                          {number(row.median)}
                        </TableCell>
                        <TableCell className="px-3 py-2 text-right tabular-nums">{number(row.max)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          ) : null}
        </TabsContent>
      )}
    </Tabs>
  )
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-card px-3.5 py-3">
      <span className="block text-xs text-muted-foreground">{label}</span>
      <strong className="mt-1 block text-lg font-semibold tabular-nums">{value.toLocaleString()}</strong>
    </div>
  )
}
