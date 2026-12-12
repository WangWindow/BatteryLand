import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronDown, Loader2 } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { api } from "@/api/client"
import type { DomainShiftConfig, DomainShiftFeatureSource } from "@/api/types"
import { Empty, ErrorNotice, Loading } from "@/components/common"
import { PageHeader } from "@/components/layout"
import { NextStepInline } from "@/components/next-step"
import { Button } from "@/components/ui/button"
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
import { invalidateQueries, qk } from "@/lib/query-keys"
import type { FeatureSpace } from "./feature-choice"
import { ModelEmbeddingResults } from "./model-embedding"
import { PhysicalFeatureResults } from "./physical-results-tabs"
import { CacheStatus, DatasetChecklist, ModelSource } from "./settings-panel"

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

export function FeatureAnalysis({
  featureSpace,
  onBack,
}: {
  featureSpace: FeatureSpace
  onBack: () => void
}) {
  const queryClient = useQueryClient()
  const sources = useQuery({ queryKey: qk.sources(), queryFn: ({ signal }) => api.sources(signal) })
  const models = useQuery({
    queryKey: qk.domainShiftModels(),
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
    queryKey: qk.domainShiftCache(selected, stride, context),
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
    queryKey: qk.domainShiftJob(jobId),
    queryFn: ({ signal }) => api.domainShiftJob(jobId, signal),
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      const state = query.state.data?.state
      return state && ["completed", "completed_with_errors", "failed"].includes(state) ? false : 1000
    },
  })
  useEffect(() => {
    if (job.data && ["completed", "completed_with_errors"].includes(job.data.state)) {
      void invalidateQueries(queryClient, qk.domainShiftCachePrefix())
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
        back={{ label: "返回特征选择", onClick: onBack }}
        title={featureSpace === "model" ? "模型特征对比与可视化" : "物理特征对比"}
        description="选择源域和目标域后开始分析。"
      />
      <ErrorNotice error={error} />
      {sources.isPending ? (
        <Loading />
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[360px_minmax(0,1fr)]">
          <aside className="flex flex-col gap-4 rounded-lg border border-border bg-muted/20 p-4">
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
                    <FieldDescription>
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
                    <FieldDescription>超过上限时均匀抽样；0 表示不限。</FieldDescription>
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
                <CollapsibleTrigger className="group flex w-full items-center justify-between gap-2 px-3 py-2 text-sm font-medium hover:bg-muted/40">
                  高级参数
                  <span className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                    通常保持默认
                    <ChevronDown
                      className="size-4 transition-transform group-data-[state=open]:rotate-180"
                      aria-hidden="true"
                    />
                  </span>
                </CollapsibleTrigger>
                <CollapsibleContent className="flex flex-col gap-3 border-t border-border p-4">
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
                      <FieldDescription>有效样本比例低于此值的特征会被剔除。</FieldDescription>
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
                        <FieldDescription>0 保留原始特征；同时影响投影和距离计算。</FieldDescription>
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
                            <FieldDescription>控制进入 t-SNE 的维度，实际值会按样本量调整。</FieldDescription>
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
                            <FieldDescription>控制 t-SNE 邻域尺度，样本不足时会自动降低。</FieldDescription>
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
          <section className="flex min-w-0 flex-col gap-4">
            {result?.analysis_run_id && (
              <NextStepInline
                action={
                  <Button asChild size="sm" variant="outline">
                    <Link to={`/analysis/runs/${encodeURIComponent(result.analysis_run_id)}`}>
                      打开分析记录
                    </Link>
                  </Button>
                }
              >
                分析已完成，记录已保存。
              </NextStepInline>
            )}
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
