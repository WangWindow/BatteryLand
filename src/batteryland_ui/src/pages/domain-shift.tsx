import { Button, FormControl, Select } from "@primer/react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useMemo, useState } from "react"
import { api } from "../api/client"
import type {
  DomainShiftAnalysis,
  DomainShiftConfig,
  DomainShiftDistribution,
  DomainShiftFeatureSource,
} from "../api/types"
import { ChartView, type ViewChart } from "../components/chart-view"
import { Empty, ErrorNotice, Loading, PageHeader } from "../components/common"
import { ModelEmbeddingResults } from "../features/domain-shift/model-embedding"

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

  if (featureSpace) {
    return <FeatureAnalysis featureSpace={featureSpace} onBack={() => setFeatureSpace(null)} />
  }

  return (
    <>
      <PageHeader title="电池域差异分析" description="选择要比较的特征类型，分析完成后可返回这里继续选择。" />
      <section className="domain-feature-choice" aria-label="选择特征类型">
        <article className="domain-feature-card">
          <h2>物理特征分析</h2>
          <p>比较源域和目标域的电压、温度、倍率、曲线形状等统计与物理机理特征。</p>
          <Button variant="primary" onClick={() => setFeatureSpace("physical")}>
            物理特征
          </Button>
        </article>
        <article className="domain-feature-card">
          <h2>模型特征分析</h2>
          <p>选择已完成实验权重，比较模型提取的特征，查看特征可视化与电池匹配。</p>
          <Button variant="primary" onClick={() => setFeatureSpace("model")}>
            模型特征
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

  return (
    <>
      <PageHeader
        title={featureSpace === "model" ? "模型特征对比与可视化" : "物理特征对比"}
        description={
          featureSpace === "model"
            ? "加载已完成实验的模型权重，对比源域和目标域的模型特征。"
            : "比较源域和目标域的统计与物理机理特征，查看特征差异和分布。"
        }
        actions={<Button onClick={onBack}>返回特征选择</Button>}
      />
      <ErrorNotice error={error} />
      {sources.isPending ? (
        <Loading />
      ) : (
        <div className="domain-shift-layout">
          <aside className="domain-shift-config">
            <div className="section-title">
              <h2>分析设置</h2>
              <span className="subtle">源域和目标域均可多选</span>
            </div>
            {featureSpace === "model" && (
              <section className="domain-model-settings">
                <FormControl>
                  <FormControl.Label>已完成实验</FormControl.Label>
                  <Select
                    aria-label="已完成实验"
                    value={selectedModel?.experiment_id ?? ""}
                    disabled={models.isPending || !models.data?.length}
                    onChange={(event) => {
                      setExperimentId(event.target.value)
                      setCheckpointId("")
                    }}
                  >
                    <Select.Option value="">
                      {models.isPending ? "加载已完成实验…" : "选择实验"}
                    </Select.Option>
                    {models.data?.map((item) => (
                      <Select.Option key={item.experiment_id} value={item.experiment_id}>
                        {item.name}
                        {item.model_type ? ` · ${item.model_type}` : ""}
                        {` · ${item.experiment_id}`}
                      </Select.Option>
                    ))}
                  </Select>
                </FormControl>
                {models.data?.length === 0 && (
                  <p className="subtle">暂无已完成实验，请先完成预训练并保存模型权重。</p>
                )}
                {availableCheckpoints.length > 1 && (
                  <FormControl>
                    <FormControl.Label>权重文件</FormControl.Label>
                    <Select
                      aria-label="权重文件"
                      value={selectedCheckpoint?.id ?? ""}
                      onChange={(event) => setCheckpointId(event.target.value)}
                    >
                      {availableCheckpoints.map((item) => (
                        <Select.Option key={item.id} value={item.id}>
                          {item.name}
                          {item.run_id ? ` · ${item.run_id}` : ""}
                        </Select.Option>
                      ))}
                    </Select>
                  </FormControl>
                )}
                {selectedModel && (
                  <p className="subtle">
                    模型：{selectedModel.model_type} · 实验编号：{selectedModel.experiment_id}
                  </p>
                )}
                {selectedCheckpoint && (
                  <details className="domain-details" style={{ overflowWrap: "anywhere" }}>
                    <summary>权重：{selectedCheckpoint.name}</summary>
                    <p>运行编号：{selectedCheckpoint.run_id ?? "未登记运行编号"}</p>
                    <p>
                      权重路径：<code>{selectedCheckpoint.relative_path}</code>
                    </p>
                  </details>
                )}
                {selectedCheckpoint?.reason && <p className="danger">{selectedCheckpoint.reason}</p>}
                {selectedModel && selectedModel.checkpoints.length === 0 && (
                  <p className="subtle">该实验未找到完整权重文件，请先保存模型权重。</p>
                )}
              </section>
            )}
            <FormControl>
              <FormControl.Label>源域数据集</FormControl.Label>
              <DatasetChecklist
                items={sources.data?.items ?? []}
                selected={sourceIds}
                blocked={targetIds}
                onChange={setSourceIds}
              />
            </FormControl>
            <FormControl>
              <FormControl.Label>目标域数据集</FormControl.Label>
              <DatasetChecklist
                items={sources.data?.items ?? []}
                selected={targetIds}
                blocked={sourceIds}
                onChange={setTargetIds}
              />
            </FormControl>
            <div className="domain-field-grid">
              <FormControl>
                <FormControl.Label>采样步长</FormControl.Label>
                <input
                  aria-label="采样步长"
                  type="number"
                  min={1}
                  max={100}
                  step={1}
                  value={Number.isFinite(stride) ? stride : ""}
                  onChange={(event) => setStride(event.target.valueAsNumber)}
                />
                <p className="subtle">
                  {featureSpace === "model" ? "每 N 个窗口取 1 个。" : "每 N 个循环取 1 个。"}1
                  表示使用全部样本。
                </p>
                {!strideValid && <p className="danger">采样步长须为 1 到 100 的整数。</p>}
              </FormControl>
              <FormControl>
                <FormControl.Label>
                  {featureSpace === "model" ? "每电池最多窗口数" : "每电池最多循环数"}
                </FormControl.Label>
                <input
                  aria-label={featureSpace === "model" ? "每电池最多窗口数" : "每电池最多循环数"}
                  type="number"
                  min={0}
                  max={10000}
                  step={1}
                  value={Number.isFinite(maxCycles) ? maxCycles : ""}
                  onChange={(event) => setMaxCycles(event.target.valueAsNumber)}
                />
                <p className="subtle">限制每块电池参与分析的样本数，超过上限时均匀抽样；0 表示不限。</p>
                {!maxCyclesValid && <p className="danger">样本上限须为 0 到 10000 的整数。</p>}
              </FormControl>
            </div>
            <FormControl>
              <FormControl.Label>分析粒度</FormControl.Label>
              <Select
                aria-label="分析粒度"
                value={level}
                onChange={(event) => setLevel(event.target.value as "cycle" | "cell")}
              >
                <Select.Option value="cycle">{featureSpace === "model" ? "窗口级" : "循环级"}</Select.Option>
                <Select.Option value="cell">
                  {featureSpace === "model" ? "电池级（窗口特征取均值）" : "电池级（循环特征取中位数）"}
                </Select.Option>
              </Select>
            </FormControl>
            {featureSpace === "physical" ? (
              <FormControl>
                <FormControl.Label>最低覆盖率</FormControl.Label>
                <input
                  aria-label="最低覆盖率"
                  type="number"
                  min={0}
                  max={1}
                  step={0.05}
                  value={Number.isFinite(minimumCoverage) ? minimumCoverage : ""}
                  onChange={(event) => setMinimumCoverage(event.target.valueAsNumber)}
                />
                <p className="subtle">剔除任何所选数据集中有效样本比例低于此值的特征。</p>
                {!coverageValid && <p className="danger">最低覆盖率须在 0 到 1 之间。</p>}
              </FormControl>
            ) : (
              <section className="domain-model-settings">
                <h3>模型特征可视化</h3>
                <FormControl>
                  <FormControl.Label>降维方法</FormControl.Label>
                  <Select
                    aria-label="降维方法"
                    value={projectionMethod}
                    onChange={(event) => setProjectionMethod(event.target.value as "tsne" | "pca")}
                  >
                    <Select.Option value="tsne">t-SNE（PCA 预降维）</Select.Option>
                    <Select.Option value="pca">PCA</Select.Option>
                  </Select>
                </FormControl>
                <FormControl>
                  <FormControl.Label>池化维度</FormControl.Label>
                  <input
                    aria-label="池化维度"
                    type="number"
                    min={0}
                    max={4096}
                    step={1}
                    value={Number.isFinite(poolDim) ? poolDim : ""}
                    onChange={(event) => setPoolDim(event.target.valueAsNumber)}
                  />
                  <p className="subtle">0 保留原始特征；池化维度同时影响投影和距离计算。</p>
                  {!poolValid && <p className="danger">池化维度须为 0 或 2 到 4096 的整数。</p>}
                </FormControl>
                {projectionMethod === "tsne" && (
                  <>
                    <FormControl>
                      <FormControl.Label>PCA 预降维维度</FormControl.Label>
                      <input
                        aria-label="PCA 预降维维度"
                        type="number"
                        min={2}
                        max={256}
                        step={1}
                        value={Number.isFinite(pcaDim) ? pcaDim : ""}
                        onChange={(event) => setPcaDim(event.target.valueAsNumber)}
                      />
                      <p className="subtle">控制进入 t-SNE 的特征维度，实际值会按样本量和特征维度调整。</p>
                      {!pcaDimValid && <p className="danger">PCA 预降维维度须为 2 到 256 的整数。</p>}
                    </FormControl>
                    <FormControl>
                      <FormControl.Label>Perplexity</FormControl.Label>
                      <input
                        aria-label="Perplexity"
                        type="number"
                        min={1}
                        max={100}
                        value={Number.isFinite(perplexity) ? perplexity : ""}
                        onChange={(event) => setPerplexity(event.target.valueAsNumber)}
                      />
                      <p className="subtle">控制 t-SNE 观察的邻域尺度，样本不足时会自动降低。</p>
                      {!perplexityValid && <p className="danger">Perplexity 须在 1 到 100 之间。</p>}
                    </FormControl>
                  </>
                )}
                <p className="subtle">
                  {level === "cell" ? "每个点对应一块电池的窗口特征均值。" : "每个点对应一个早期循环窗口。"}
                  距离摘要和电池匹配始终按每块电池的窗口特征均值计算。
                </p>
              </section>
            )}
            {selected.length > 0 && modelReady && (
              <section className="cache-status">
                <strong>特征缓存</strong>
                {cache.isPending ? (
                  <span className="subtle">正在检查…</span>
                ) : (
                  <>
                    {cache.data?.items.map((item) => (
                      <span key={item.source_id}>
                        {item.name}：{item.cached_files}/{item.total_files}
                      </span>
                    ))}
                    {jobRunning && job.data && (
                      <progress max={Math.max(job.data.total, 1)} value={job.data.done} />
                    )}
                    {job.data?.error && <span className="danger">{job.data.error}</span>}
                    {job.data?.failed.map(([sourceId, fileName, message]) => (
                      <span key={`${sourceId}:${fileName}`} className="danger">
                        {sourceId}/{fileName}：{message}
                      </span>
                    ))}
                  </>
                )}
              </section>
            )}
            {cache.data?.missing_files ? (
              <Button
                variant="primary"
                loading={build.isPending}
                disabled={!selected.length || !modelReady || !settingsValid || jobRunning}
                onClick={() => build.mutate(buildKey)}
              >
                提取剩余 {cache.data.missing_files} 个文件的特征
              </Button>
            ) : (
              <Button
                variant="primary"
                loading={analyze.isPending}
                disabled={!ready}
                onClick={() => analyze.mutate(config)}
              >
                开始分析
              </Button>
            )}
          </aside>
          <section className="domain-shift-results">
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
                <p>首次分析需要先提取特征；已有特征会自动复用。</p>
              </Empty>
            )}
          </section>
        </div>
      )}
    </>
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
  const toggle = (id: string, checked: boolean) =>
    onChange(checked ? [...new Set([...selected, id])] : selected.filter((item) => item !== id))

  return (
    <div className="dataset-checklist">
      <div className="dataset-checklist-actions">
        <label>
          <input
            type="checkbox"
            checked={allSelected}
            disabled={!available.length}
            onChange={() => onChange(allSelected ? [] : available.map((item) => item.id))}
          />
          <span>Select all（全选）</span>
        </label>
        <button type="button" disabled={!selected.length} onClick={() => onChange([])}>
          清空
        </button>
      </div>
      <div className="dataset-checklist-items">
        {items.map((item) => {
          const disabled = blocked.includes(item.id)
          return (
            <label key={item.id} className={disabled ? "is-disabled" : undefined}>
              <input
                type="checkbox"
                checked={selected.includes(item.id)}
                disabled={disabled}
                onChange={(event) => toggle(item.id, event.target.checked)}
              />
              <span>{item.name}</span>
              <small>{item.available_battery_count} 个电池</small>
            </label>
          )
        })}
      </div>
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
    <>
      <div className="tabs domain-tabs" role="tablist" aria-label="物理特征分析结果">
        {tabs.map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "overview" && (
        <>
          <div className="domain-metrics">
            <Metric label="源域数据集" value={result.summary.source_count} />
            <Metric label="目标域数据集" value={result.summary.target_count} />
            <Metric label="参与比较的特征" value={result.summary.feature_count} />
            <Metric label={`分析样本（${result.summary.sample_unit}）`} value={result.summary.sample_count} />
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>数据集</th>
                  <th>域</th>
                  <th>电池数</th>
                  <th>分析样本</th>
                  <th>提取循环</th>
                  <th>额定容量 Ah</th>
                  <th>温度覆盖</th>
                </tr>
              </thead>
              <tbody>
                {result.datasets.map((row) => (
                  <tr key={row.source_id}>
                    <td>{row.name}</td>
                    <td>{row.domain}</td>
                    <td>{row.cells}</td>
                    <td>{row.samples}</td>
                    <td>{row.extracted_cycles}</td>
                    <td>{row.nominal_capacity_range}</td>
                    <td>
                      {row.temperature_coverage == null
                        ? "—"
                        : `${(row.temperature_coverage * 100).toFixed(1)}%`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="domain-overview-caption">
            温度覆盖低、额定容量差异大的数据集，其分布差异也可能受测量方式影响。
          </p>
          <details className="domain-details">
            <summary>被剔除的特征（{result.dropped_features.length}）</summary>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>特征</th>
                    <th>原因</th>
                  </tr>
                </thead>
                <tbody>
                  {result.dropped_features.map((row) => (
                    <tr key={row.feature}>
                      <td>{row.feature}</td>
                      <td>{row.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
      {tab === "space" && (
        <>
          <div className="domain-space-controls">
            <FormControl>
              <FormControl.Label>PCA 着色</FormControl.Label>
              <Select
                aria-label="PCA 着色"
                value={colorBy}
                onChange={(event) => setColorBy(event.target.value as "dataset" | "domain")}
              >
                <Select.Option value="dataset">按数据集</Select.Option>
                <Select.Option value="domain">按源域 / 目标域</Select.Option>
              </Select>
            </FormControl>
          </div>
          <ChartView chart={pcaChart(result, colorBy)} />
          <div className="domain-loading-grid">
            {Object.entries(result.pca.loadings).map(([component, rows]) => (
              <section key={component}>
                <h3>{component} 主要贡献特征</h3>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>特征</th>
                        <th>载荷</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.feature}>
                          <td>{row.feature}</td>
                          <td>{number(row.loading, 4)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
          </div>
        </>
      )}
      {tab === "shift" && (
        <>
          {result.shift.length > 0 ? (
            <ChartView chart={shiftChart(result)} />
          ) : (
            <Empty title="暂无可比较的特征" />
          )}
          <div className="table-wrap">
            <table style={{ minWidth: 1180 }}>
              <thead>
                <tr>
                  <th>特征名称</th>
                  <th>特征分组</th>
                  <th>源域均值</th>
                  <th>目标域均值</th>
                  <th>源域标准差</th>
                  <th>目标域标准差</th>
                  <th>归一化距离</th>
                  <th>标准化均值差</th>
                  <th>源域样本数</th>
                  <th>目标域样本数</th>
                </tr>
              </thead>
              <tbody>
                {result.shift.map((row) => (
                  <tr key={row.feature}>
                    <td>{row.feature}</td>
                    <td>{row.group}</td>
                    <td>{number(row.source_mean, 4)}</td>
                    <td>{number(row.target_mean, 4)}</td>
                    <td>{number(row.source_std, 4)}</td>
                    <td>{number(row.target_std, 4)}</td>
                    <td>{number(row.wd_norm, 4)}</td>
                    <td>{number(row.smd, 4)}</td>
                    <td>{row.n_source}</td>
                    <td>{row.n_target}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ marginTop: 12 }}>
            <Button onClick={() => downloadShiftCsv(result.shift)}>下载差异表 CSV</Button>
          </div>
          <h3 className="domain-subheading">数据集两两比较</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>源域数据集</th>
                  <th>目标域数据集</th>
                  <th>平均距离</th>
                </tr>
              </thead>
              <tbody>
                {result.pairwise.map((row) => (
                  <tr key={`${row.source_id}:${row.target_id}`}>
                    <td>{row.source_name}</td>
                    <td>{row.target_name}</td>
                    <td>{number(row.mean_distance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {tab === "distribution" && (
        <>
          <div className="domain-distribution-controls">
            <FormControl>
              <FormControl.Label>特征</FormControl.Label>
              <Select
                aria-label="单特征"
                value={feature}
                onChange={(event) => setSelectedFeature(event.target.value)}
                disabled={!result.features.length}
              >
                {result.features.map((item) => (
                  <Select.Option key={item.name} value={item.name}>
                    {item.name} · {item.group}
                  </Select.Option>
                ))}
              </Select>
            </FormControl>
            <FormControl>
              <FormControl.Label>图形</FormControl.Label>
              <Select
                aria-label="分布图形"
                value={distributionKind}
                onChange={(event) => setDistributionKind(event.target.value as "histogram" | "boxplot")}
              >
                <Select.Option value="histogram">直方图</Select.Option>
                <Select.Option value="boxplot">箱线图</Select.Option>
              </Select>
            </FormControl>
            <FormControl>
              <FormControl.Label>分布分组</FormControl.Label>
              <Select
                aria-label="分布分组"
                value={groupBy}
                onChange={(event) => setGroupBy(event.target.value as "dataset" | "domain")}
              >
                <Select.Option value="dataset">按数据集</Select.Option>
                <Select.Option value="domain">按源域 / 目标域</Select.Option>
              </Select>
            </FormControl>
            {distributionKind === "histogram" && (
              <FormControl>
                <FormControl.Label>直方图分箱数</FormControl.Label>
                <input
                  aria-label="直方图分箱数"
                  type="number"
                  min={10}
                  max={100}
                  step={1}
                  value={Number.isFinite(bins) ? bins : ""}
                  onChange={(event) => setBins(event.target.valueAsNumber)}
                />
                {!binsValid && <p className="danger">直方图分箱数须为 10 到 100 的整数。</p>}
              </FormControl>
            )}
            <label className="domain-clip-control">
              <input
                aria-label="裁剪极值"
                type="checkbox"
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
              <ChartView
                chart={
                  distributionKind === "boxplot"
                    ? distributionBoxChart(distribution.data)
                    : distributionChart(distribution.data)
                }
              />
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>数据集</th>
                      <th>样本数</th>
                      <th>均值</th>
                      <th>标准差</th>
                      <th>最小值</th>
                      <th>中位数</th>
                      <th>最大值</th>
                    </tr>
                  </thead>
                  <tbody>
                    {distribution.data.statistics.map((row) => (
                      <tr key={row.source_id}>
                        <td>{row.name}</td>
                        <td>{row.count}</td>
                        <td>{number(row.mean)}</td>
                        <td>{number(row.std)}</td>
                        <td>{number(row.min)}</td>
                        <td>{number(row.median)}</td>
                        <td>{number(row.max)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
        </>
      )}
    </>
  )
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <section className="domain-metric">
      <span>{label}</span>
      <strong>{value.toLocaleString()}</strong>
    </section>
  )
}
