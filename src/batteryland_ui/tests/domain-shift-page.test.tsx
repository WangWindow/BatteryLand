import { fireEvent, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { DomainShiftAnalysis, DomainShiftJob, DomainShiftModelOption } from "../src/api/types"
import DomainShiftPage from "../src/pages/domain-shift"
import { renderWithProviders } from "./render"

vi.mock("echarts/core", () => ({
  use: vi.fn(),
  init: () => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() }),
}))

vi.mock("../src/components/common", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/components/common")>()),
  PageHeader: ({ title, actions }: { title: string; actions?: ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {actions}
    </header>
  ),
  Empty: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Loading: () => <span>加载中</span>,
  ErrorNotice: ({ error }: { error?: Error }) => (error ? <p>{error.message}</p> : null),
}))
vi.mock("../src/components/chart-view", () => ({
  ChartView: ({ chart }: { chart: { title: string } }) => <h3>{chart.title}</h3>,
}))
vi.mock("../src/api/client", () => ({
  api: {
    sources: vi.fn(),
    domainShiftModels: vi.fn(),
    domainShiftArchitectures: vi.fn(),
    domainShiftCacheStatus: vi.fn(),
    startDomainShiftBuild: vi.fn(),
    domainShiftJob: vi.fn(),
    domainShiftAnalysis: vi.fn(),
    domainShiftDistribution: vi.fn(),
  },
}))

const checkpointLocation = {
  run_id: "experiment_20261106_170954_818407_4155310",
  relative_key:
    "experiments/experiment/runs/experiment_20261106_170954_818407_4155310/checkpoint/pretrained.pth",
  relative_path:
    "var/experiments/experiment/runs/experiment_20261106_170954_818407_4155310/checkpoint/pretrained.pth",
}
const physicalResult: DomainShiftAnalysis = {
  analysis_run_id: "run-1",
  representation: { feature_space: "physical", model: null },
  summary: { source_count: 1, target_count: 1, feature_count: 2, sample_count: 3, sample_unit: "循环" },
  datasets: [],
  features: [{ name: "charge_V_mean", group: "电压统计" }],
  dropped_features: [],
  pca: { points: [], explained_variance: [], loadings: {} },
  shift: [
    {
      feature: "charge_V_mean",
      group: "电压统计",
      source_mean: 3.5,
      target_mean: 3.6,
      source_std: 0.1,
      target_std: 0.2,
      wd_norm: 0.5,
      smd: 0.4,
      n_source: 2,
      n_target: 2,
    },
  ],
  pairwise: [],
}
const modelResult: DomainShiftAnalysis = {
  ...physicalResult,
  representation: {
    feature_space: "model",
    model: { experiment_id: "experiment", checkpoint_id: "weight", layer: "embedding" },
    model_type: "TestEncoder",
    checkpoint_name: "pretrained.pth",
    weight_source: "checkpoint",
  },
  summary: { ...physicalResult.summary, sample_unit: "电池" },
  features: [{ name: "embedding_0000", group: "模型表示" }],
  shift: [],
  model_analysis: {
    method: "tsne",
    input_dimensions: 128,
    pooled_dimensions: 64,
    pca_dimensions: 2,
    perplexity: 1,
    explained_variance: [],
    reference_threshold: 0.1,
    warnings: [],
    points: [
      {
        dataset: "source",
        dataset_name: "源数据",
        domain: "源域",
        cell_uid: "source/a",
        cycle_number: null,
        x: 0,
        y: 0,
      },
      {
        dataset: "source",
        dataset_name: "源数据",
        domain: "源域",
        cell_uid: "source/b",
        cycle_number: null,
        x: 1,
        y: 0,
      },
      {
        dataset: "target",
        dataset_name: "目标数据",
        domain: "目标域",
        cell_uid: "target/c",
        cycle_number: null,
        x: 0.1,
        y: 0.1,
      },
    ],
    similarities: [
      {
        target_id: "target",
        target_name: "目标数据",
        samples: 1,
        centroid_cosine_distance: 0.01,
        mean_nearest_source_distance: 0.02,
        outside_source_fraction: 0,
      },
    ],
    matches: [
      {
        target_id: "target",
        target_name: "目标数据",
        cell_uid: "target/c",
        nearest_source_id: "source",
        nearest_source_name: "源数据",
        nearest_source_cell_uid: "source/a",
        cosine_distance: 0.02,
        outside_source: false,
      },
    ],
  },
}

const experiment: DomainShiftModelOption = {
  experiment_id: "experiment",
  name: "源域预训练",
  model_type: "TestEncoder",
  checkpoints: [
    { id: "weight", name: "pretrained.pth", supported: true, reason: null, ...checkpointLocation },
  ],
}
const modelContext = {
  feature_space: "model" as const,
  model: { experiment_id: "experiment", checkpoint_id: "weight", layer: "embedding" as const },
}

const physicalContext = { feature_space: "physical" as const, model: null }
const commonConfig = {
  source_ids: ["source"],
  target_ids: ["target"],
  stride: 1,
  max_cycles: 200,
  minimum_coverage: 0.5,
  feature_groups: [],
  excluded_features: [],
  seed: 42,
  points_per_dataset: 3000,
  pca_fit: "all",
}

function renderPage() {
  return renderWithProviders(<DomainShiftPage />)
}

async function enterAnalysis(mode: "物理特征" | "模型特征") {
  fireEvent.click(screen.getByRole("button", { name: mode }))
  await screen.findByRole("button", { name: "返回特征选择" })
  await screen.findAllByRole("checkbox", { name: /源数据/ })
}

async function selectExperiment(id = "experiment") {
  const select = await screen.findByRole("combobox", { name: "已完成实验" })
  await waitFor(() => expect(select.querySelector(`option[value="${id}"]`)).not.toBeNull())
  fireEvent.change(select, { target: { value: id } })
}

async function selectData() {
  await screen.findAllByRole("checkbox", { name: /源数据/ })
  fireEvent.click(screen.getAllByRole("checkbox", { name: /源数据/ })[0])
  fireEvent.click(screen.getAllByRole("checkbox", { name: /目标数据/ })[1])
}

async function clickAnalyze() {
  await waitFor(() => expect(screen.getByRole("button", { name: "开始分析" })).toBeEnabled())
  fireEvent.click(screen.getByRole("button", { name: "开始分析" }))
}

async function startModelAnalysis() {
  await clickAnalyze()
  return screen.findByRole("heading", { name: "t-SNE 联合降维图" })
}

function returnToSelection() {
  fireEvent.click(screen.getByRole("button", { name: "返回特征选择" }))
  expect(screen.getByRole("button", { name: "物理特征" })).toBeInTheDocument()
  expect(screen.getByRole("button", { name: "模型特征" })).toBeInTheDocument()
}

function changeNumber(name: string, value: string) {
  fireEvent.change(screen.getByRole("spinbutton", { name }), { target: { value } })
}

function changeChoice(name: string, value: string) {
  fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } })
}

describe("domain shift feature selection and completed model analysis", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.sources).mockResolvedValue({
      items: [
        { id: "source", name: "源数据", available_battery_count: 1 },
        { id: "target", name: "目标数据", available_battery_count: 1 },
      ],
      total: 2,
      page: 1,
      page_size: 20,
    } as Awaited<ReturnType<typeof api.sources>>)
    vi.mocked(api.domainShiftModels).mockResolvedValue([experiment])
    vi.mocked(api.domainShiftCacheStatus).mockResolvedValue({ items: [], missing_files: 0 })
    vi.mocked(api.domainShiftAnalysis).mockImplementation(async (config) =>
      config.feature_space === "physical" ? physicalResult : modelResult,
    )
    vi.mocked(api.domainShiftDistribution).mockResolvedValue({
      feature: "charge_V_mean",
      series: [],
      statistics: [],
      box_statistics: [],
      trend_series: [],
    })
    const job: DomainShiftJob = {
      id: "job",
      state: "completed",
      source_ids: ["source"],
      source_names: { source: "源数据" },
      stride: 1,
      workers: 1,
      feature_space: "physical",
      model: null,
      done: 2,
      total: 2,
      current_file: null,
      built: 2,
      failed: [],
      error: null,
      created_at: "2026-01-01T00:00:00+00:00",
      updated_at: "2026-01-01T00:00:01+00:00",
    }
    vi.mocked(api.startDomainShiftBuild).mockResolvedValue(job)
    vi.mocked(api.domainShiftJob).mockResolvedValue(job)
  })

  it("starts with physical and model choices before loading analysis dependencies", () => {
    renderPage()
    expect(screen.getByRole("button", { name: "物理特征" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "模型特征" })).toBeInTheDocument()
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "开始分析" })).not.toBeInTheDocument()
    expect(api.sources).not.toHaveBeenCalled()
    expect(api.domainShiftModels).not.toHaveBeenCalled()
    expect(api.domainShiftCacheStatus).not.toHaveBeenCalled()
  })

  it("links a completed analysis to its saved analysis run", async () => {
    renderPage()
    await enterAnalysis("模型特征")
    await selectExperiment()
    await selectData()
    await clickAnalyze()

    expect(await screen.findByText("分析已完成，记录已保存。")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "打开分析记录" })).toHaveAttribute("href", "/analysis/runs/run-1")
  })

  it("keeps the only completed experiment selectable and waits for the user's choice", async () => {
    renderPage()
    await enterAnalysis("模型特征")
    await screen.findByRole("option", { name: /源域预训练/ })
    expect(screen.getByRole("combobox", { name: "已完成实验" })).toHaveValue("")
    await selectData()
    expect(screen.getByRole("button", { name: "开始分析" })).toBeDisabled()
    expect(api.domainShiftCacheStatus).not.toHaveBeenCalled()
    await selectExperiment()
    expect(screen.getByText(checkpointLocation.relative_path)).toBeInTheDocument()
    expect(screen.getByText(`运行编号：${checkpointLocation.run_id}`)).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "分析粒度" })).toHaveValue("cell")
    expect(screen.getByRole("combobox", { name: "降维方法" })).toHaveValue("tsne")
    expect(screen.getByRole("spinbutton", { name: "采样步长" })).toHaveValue(1)
    expect(screen.getByRole("spinbutton", { name: "每电池最多窗口数" })).toHaveValue(200)
    expect(screen.getByRole("spinbutton", { name: "池化维度" })).toHaveValue(64)
    expect(screen.getByRole("spinbutton", { name: "PCA 预降维维度" })).toHaveValue(50)
    expect(screen.getByRole("spinbutton", { name: "Perplexity" })).toHaveValue(30)
    expect(screen.queryByRole("textbox", { name: "模型参数" })).not.toBeInTheDocument()
    for (const label of ["模型来源", "推理批大小", "推理设备", "随机种子", "t-SNE 迭代次数"]) {
      expect(screen.queryByText(label, { exact: true })).not.toBeInTheDocument()
    }
    expect(api.domainShiftArchitectures).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(api.domainShiftCacheStatus).toHaveBeenLastCalledWith(["source", "target"], 1, modelContext),
    )
  })

  it("extracts the selected completed weights using automatic inference settings", async () => {
    vi.mocked(api.domainShiftCacheStatus).mockResolvedValue({ items: [], missing_files: 2 })
    renderPage()
    await enterAnalysis("模型特征")
    await selectExperiment()
    await selectData()
    fireEvent.click(await screen.findByRole("button", { name: "提取剩余 2 个文件的特征" }))
    await waitFor(() =>
      expect(api.startDomainShiftBuild).toHaveBeenCalledWith(["source", "target"], 1, 4, modelContext),
    )
  })

  it("analyzes battery embeddings with editable defaults and keeps result filtering", async () => {
    renderPage()
    await enterAnalysis("模型特征")
    await selectExperiment()
    await selectData()
    await startModelAnalysis()
    expect(api.domainShiftAnalysis).toHaveBeenCalledWith({
      ...commonConfig,
      ...modelContext,
      level: "cell",
      projection_method: "tsne",
      pool_dim: 64,
      pca_dim: 50,
      tsne_perplexity: 30,
      tsne_iterations: 1000,
    })
    expect(screen.getByRole("img", { name: "源域与目标域模型 embedding 联合降维图" })).toBeInTheDocument()
    expect(screen.getByText("target/c")).toBeInTheDocument()
    expect(screen.queryByRole("tab")).not.toBeInTheDocument()
    expect(api.domainShiftDistribution).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole("textbox", { name: "查找目标电池" }), { target: { value: "missing" } })
    expect(screen.getByText("没有符合筛选条件的目标电池。")).toBeInTheDocument()
  })

  it("switches completed experiments and removes analysis results for the previous weights", async () => {
    const other = { ...experiment, experiment_id: "other", name: "另一预训练实验" }
    vi.mocked(api.domainShiftModels).mockResolvedValue([experiment, other])
    renderPage()
    await enterAnalysis("模型特征")
    await selectData()
    await screen.findByRole("option", { name: /另一预训练实验/ })
    expect(screen.getByRole("button", { name: "开始分析" })).toBeDisabled()
    expect(api.domainShiftCacheStatus).not.toHaveBeenCalled()
    await selectExperiment()
    await startModelAnalysis()
    await selectExperiment("other")
    await waitFor(() =>
      expect(api.domainShiftCacheStatus).toHaveBeenLastCalledWith(["source", "target"], 1, {
        ...modelContext,
        model: { experiment_id: "other", checkpoint_id: "weight", layer: "embedding" },
      }),
    )
    expect(screen.queryByRole("heading", { name: "t-SNE 联合降维图" })).not.toBeInTheDocument()
  })

  it("offers only usable weights and resets the analysis when another weight is selected", async () => {
    vi.mocked(api.domainShiftModels).mockResolvedValue([
      {
        ...experiment,
        checkpoints: [
          {
            ...experiment.checkpoints[0],
            id: "broken",
            name: "adapter.pth",
            supported: false,
            reason: "非完整权重",
          },
          experiment.checkpoints[0],
          { ...experiment.checkpoints[0], id: "other-weight", name: "later.pth" },
        ],
      },
    ])
    renderPage()
    await enterAnalysis("模型特征")
    await selectExperiment()
    await screen.findByRole("combobox", { name: "权重文件" })
    expect(screen.getByRole("combobox", { name: "权重文件" })).toHaveValue("weight")
    expect(screen.queryByRole("option", { name: /adapter.pth/ })).not.toBeInTheDocument()
    await selectData()
    await startModelAnalysis()
    fireEvent.change(screen.getByRole("combobox", { name: "权重文件" }), {
      target: { value: "other-weight" },
    })
    await waitFor(() =>
      expect(api.domainShiftCacheStatus).toHaveBeenLastCalledWith(["source", "target"], 1, {
        ...modelContext,
        model: { experiment_id: "experiment", checkpoint_id: "other-weight", layer: "embedding" },
      }),
    )
    expect(screen.queryByRole("heading", { name: "t-SNE 联合降维图" })).not.toBeInTheDocument()
  })

  it("automatically picks the single usable weight after the experiment is selected", async () => {
    vi.mocked(api.domainShiftModels).mockResolvedValue([
      {
        ...experiment,
        checkpoints: [
          {
            ...experiment.checkpoints[0],
            id: "broken",
            name: "adapter.pth",
            supported: false,
            reason: "非完整权重",
          },
          experiment.checkpoints[0],
        ],
      },
    ])
    renderPage()
    await enterAnalysis("模型特征")
    await selectExperiment()
    await screen.findByText(checkpointLocation.relative_path)
    expect(screen.queryByRole("combobox", { name: "权重文件" })).not.toBeInTheDocument()
    await selectData()
    await waitFor(() =>
      expect(api.domainShiftCacheStatus).toHaveBeenLastCalledWith(["source", "target"], 1, modelContext),
    )
  })

  it("shows the unavailable checkpoint reason and blocks extraction and analysis", async () => {
    vi.mocked(api.domainShiftModels).mockResolvedValue([
      {
        ...experiment,
        checkpoints: [
          { ...experiment.checkpoints[0], supported: false, reason: "未找到模型源码或曲线加载器" },
        ],
      },
    ])
    renderPage()
    await enterAnalysis("模型特征")
    await selectExperiment()
    await screen.findByText("未找到模型源码或曲线加载器")
    expect(screen.getByText(checkpointLocation.relative_path)).toBeInTheDocument()
    await selectData()
    expect(screen.getByRole("button", { name: "开始分析" })).toBeDisabled()
    expect(api.domainShiftCacheStatus).not.toHaveBeenCalled()
    expect(api.startDomainShiftBuild).not.toHaveBeenCalled()
  })

  it("keeps an empty experiment selector and allows returning to physical analysis", async () => {
    vi.mocked(api.domainShiftModels).mockResolvedValue([])
    renderPage()
    await enterAnalysis("模型特征")
    await screen.findByText(/暂无已完成实验/)
    expect(screen.getByRole("combobox", { name: "已完成实验" })).toBeDisabled()
    await selectData()
    expect(screen.getByRole("button", { name: "开始分析" })).toBeDisabled()
    expect(api.domainShiftArchitectures).not.toHaveBeenCalled()
    expect(api.domainShiftCacheStatus).not.toHaveBeenCalled()
    returnToSelection()
    await enterAnalysis("物理特征")
    expect(screen.queryByRole("combobox", { name: "已完成实验" })).not.toBeInTheDocument()
    await selectData()
    await clickAnalyze()
    await screen.findByRole("tab", { name: "数据概览" })
  })

  it("extracts physical features without loading model options or requiring experiments", async () => {
    vi.mocked(api.domainShiftCacheStatus).mockResolvedValue({ items: [], missing_files: 2 })
    renderPage()
    await enterAnalysis("物理特征")
    expect(screen.queryByRole("combobox", { name: "已完成实验" })).not.toBeInTheDocument()
    expect(api.domainShiftModels).not.toHaveBeenCalled()
    await selectData()
    fireEvent.click(await screen.findByRole("button", { name: "提取剩余 2 个文件的特征" }))
    await waitFor(() =>
      expect(api.startDomainShiftBuild).toHaveBeenCalledWith(["source", "target"], 1, 4, physicalContext),
    )
  })

  it("analyzes physical features with editable analysis and distribution settings", async () => {
    renderPage()
    await enterAnalysis("物理特征")
    await selectData()
    await clickAnalyze()
    await screen.findByRole("tab", { name: "数据概览" })
    expect(api.domainShiftAnalysis).toHaveBeenCalledWith({
      ...commonConfig,
      ...physicalContext,
      level: "cycle",
    })
    expect(api.domainShiftModels).not.toHaveBeenCalled()
    expect(screen.getByRole("spinbutton", { name: "采样步长" })).toHaveValue(1)
    expect(screen.getByRole("spinbutton", { name: "每电池最多循环数" })).toHaveValue(200)
    expect(screen.getByRole("spinbutton", { name: "最低覆盖率" })).toHaveValue(0.5)
    expect(screen.getByRole("combobox", { name: "分析粒度" })).toHaveValue("cycle")
    expect(screen.queryByRole("combobox", { name: "PCA 拟合范围" })).not.toBeInTheDocument()
    expect(screen.queryByRole("spinbutton", { name: "池化维度" })).not.toBeInTheDocument()
    expect(screen.queryByRole("heading", { name: "t-SNE 联合降维图" })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole("tab", { name: "特征空间" }))
    expect(screen.getByRole("combobox", { name: "PCA 着色" })).toHaveValue("dataset")
    changeChoice("PCA 着色", "domain")
    expect(screen.getByRole("combobox", { name: "PCA 着色" })).toHaveValue("domain")
    fireEvent.click(screen.getByRole("tab", { name: "特征差异" }))
    expect(screen.getByText("charge_V_mean")).toBeInTheDocument()
    expect(api.domainShiftDistribution).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("tab", { name: "单特征分布" }))
    await screen.findByRole("option", { name: "charge_V_mean · 电压统计" })
    await waitFor(() =>
      expect(api.domainShiftDistribution).toHaveBeenCalledWith({
        ...commonConfig,
        ...physicalContext,
        level: "cycle",
        feature: "charge_V_mean",
        group_by: "dataset",
        bins: 40,
        clip: true,
      }),
    )
    expect(screen.queryByText("该特征随循环次数的变化")).not.toBeInTheDocument()
  })

  it("uses model sampling, granularity, projection and pooling choices without showing old results", async () => {
    renderPage()
    await enterAnalysis("模型特征")
    await selectExperiment()
    await selectData()
    await startModelAnalysis()
    changeNumber("采样步长", "3")
    changeNumber("每电池最多窗口数", "40")
    changeChoice("分析粒度", "cycle")
    changeChoice("降维方法", "pca")
    changeNumber("池化维度", "0")
    expect(screen.queryByRole("heading", { name: "t-SNE 联合降维图" })).not.toBeInTheDocument()
    await waitFor(() =>
      expect(api.domainShiftCacheStatus).toHaveBeenLastCalledWith(["source", "target"], 3, modelContext),
    )
    await clickAnalyze()
    await waitFor(() =>
      expect(api.domainShiftAnalysis).toHaveBeenLastCalledWith({
        ...commonConfig,
        ...modelContext,
        stride: 3,
        max_cycles: 40,
        level: "cycle",
        projection_method: "pca",
        pool_dim: 0,
        pca_dim: 50,
        tsne_perplexity: 30,
        tsne_iterations: 1000,
      }),
    )
  })

  it("uses the selected stride when extracting model features", async () => {
    vi.mocked(api.domainShiftCacheStatus).mockResolvedValue({ items: [], missing_files: 2 })
    renderPage()
    await enterAnalysis("模型特征")
    await selectExperiment()
    changeNumber("采样步长", "4")
    await selectData()
    fireEvent.click(await screen.findByRole("button", { name: "提取剩余 2 个文件的特征" }))
    await waitFor(() =>
      expect(api.startDomainShiftBuild).toHaveBeenCalledWith(["source", "target"], 4, 4, modelContext),
    )
  })

  it("submits the selected t-SNE preprocessing and neighborhood settings", async () => {
    renderPage()
    await enterAnalysis("模型特征")
    await selectExperiment()
    await selectData()
    changeNumber("PCA 预降维维度", "12")
    changeNumber("Perplexity", "8")
    await startModelAnalysis()
    expect(api.domainShiftAnalysis).toHaveBeenLastCalledWith({
      ...commonConfig,
      ...modelContext,
      level: "cell",
      projection_method: "tsne",
      pool_dim: 64,
      pca_dim: 12,
      tsne_perplexity: 8,
      tsne_iterations: 1000,
    })
  })

  it("validates t-SNE settings only while the t-SNE method is selected", async () => {
    renderPage()
    await enterAnalysis("模型特征")
    await selectExperiment()
    await selectData()
    await waitFor(() => expect(screen.getByRole("button", { name: "开始分析" })).toBeEnabled())
    changeNumber("PCA 预降维维度", "1")
    expect(screen.getByRole("button", { name: "开始分析" })).toBeDisabled()
    changeNumber("PCA 预降维维度", "50")
    changeNumber("Perplexity", "0")
    expect(screen.getByRole("button", { name: "开始分析" })).toBeDisabled()
    changeChoice("降维方法", "pca")
    expect(screen.queryByRole("spinbutton", { name: "PCA 预降维维度" })).not.toBeInTheDocument()
    expect(screen.queryByRole("spinbutton", { name: "Perplexity" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "开始分析" })).toBeEnabled()
    await clickAnalyze()
    await waitFor(() =>
      expect(api.domainShiftAnalysis).toHaveBeenLastCalledWith(
        expect.objectContaining({ projection_method: "pca", pca_dim: 50, tsne_perplexity: 30 }),
      ),
    )
  })

  it("uses physical sampling, coverage and granularity choices with a fixed joint PCA fit", async () => {
    renderPage()
    await enterAnalysis("物理特征")
    changeNumber("采样步长", "2")
    changeNumber("每电池最多循环数", "0")
    changeNumber("最低覆盖率", "0.8")
    changeChoice("分析粒度", "cell")
    expect(screen.queryByRole("combobox", { name: "PCA 拟合范围" })).not.toBeInTheDocument()
    await selectData()
    await clickAnalyze()
    await waitFor(() =>
      expect(api.domainShiftAnalysis).toHaveBeenLastCalledWith({
        ...commonConfig,
        ...physicalContext,
        stride: 2,
        max_cycles: 0,
        minimum_coverage: 0.8,
        level: "cell",
        pca_fit: "all",
      }),
    )
    expect(api.domainShiftModels).not.toHaveBeenCalled()
  })

  it("blocks invalid sampling values without requesting an invalid cache", async () => {
    renderPage()
    await enterAnalysis("模型特征")
    await selectExperiment()
    await selectData()
    await waitFor(() =>
      expect(api.domainShiftCacheStatus).toHaveBeenLastCalledWith(["source", "target"], 1, modelContext),
    )
    const cacheCalls = vi.mocked(api.domainShiftCacheStatus).mock.calls.length
    changeNumber("采样步长", "0")
    expect(screen.getByRole("button", { name: "开始分析" })).toBeDisabled()
    expect(api.domainShiftCacheStatus).toHaveBeenCalledTimes(cacheCalls)
    changeNumber("采样步长", "1.5")
    expect(screen.getByRole("button", { name: "开始分析" })).toBeDisabled()
    expect(api.domainShiftCacheStatus).toHaveBeenCalledTimes(cacheCalls)
    changeNumber("采样步长", "2")
    await waitFor(() =>
      expect(api.domainShiftCacheStatus).toHaveBeenLastCalledWith(["source", "target"], 2, modelContext),
    )
    await waitFor(() => expect(screen.getByRole("button", { name: "开始分析" })).toBeEnabled())
    changeNumber("每电池最多窗口数", "-1")
    expect(screen.getByRole("button", { name: "开始分析" })).toBeDisabled()
    expect(api.domainShiftAnalysis).not.toHaveBeenCalled()
  })

  it("blocks extraction for an invalid window limit or pooling dimension", async () => {
    vi.mocked(api.domainShiftCacheStatus).mockResolvedValue({ items: [], missing_files: 2 })
    renderPage()
    await enterAnalysis("模型特征")
    await selectExperiment()
    await selectData()
    await screen.findByRole("button", { name: "提取剩余 2 个文件的特征" })
    changeNumber("每电池最多窗口数", "1.5")
    expect(screen.getByRole("button", { name: "提取剩余 2 个文件的特征" })).toBeDisabled()
    changeNumber("每电池最多窗口数", "0")
    changeNumber("池化维度", "1")
    expect(screen.getByRole("button", { name: "提取剩余 2 个文件的特征" })).toBeDisabled()
    changeNumber("池化维度", "2.5")
    expect(screen.getByRole("button", { name: "提取剩余 2 个文件的特征" })).toBeDisabled()
    changeNumber("池化维度", "0")
    expect(screen.getByRole("button", { name: "提取剩余 2 个文件的特征" })).toBeEnabled()
    expect(api.startDomainShiftBuild).not.toHaveBeenCalled()
  })

  it("blocks physical analysis when coverage or the cycle limit is invalid", async () => {
    renderPage()
    await enterAnalysis("物理特征")
    await selectData()
    await waitFor(() => expect(screen.getByRole("button", { name: "开始分析" })).toBeEnabled())
    changeNumber("最低覆盖率", "1.1")
    expect(screen.getByRole("button", { name: "开始分析" })).toBeDisabled()
    changeNumber("最低覆盖率", "0.5")
    expect(screen.getByRole("button", { name: "开始分析" })).toBeEnabled()
    changeNumber("每电池最多循环数", "-1")
    expect(screen.getByRole("button", { name: "开始分析" })).toBeDisabled()
    expect(api.domainShiftAnalysis).not.toHaveBeenCalled()
  })

  it("uses distribution grouping, bin count and clipping choices", async () => {
    renderPage()
    await enterAnalysis("物理特征")
    await selectData()
    await clickAnalyze()
    fireEvent.click(await screen.findByRole("tab", { name: "单特征分布" }))
    await waitFor(() => expect(api.domainShiftDistribution).toHaveBeenCalled())
    changeChoice("分布分组", "domain")
    changeNumber("直方图分箱数", "20")
    fireEvent.click(screen.getByRole("checkbox", { name: "裁剪极值" }))
    await waitFor(() =>
      expect(api.domainShiftDistribution).toHaveBeenLastCalledWith({
        ...commonConfig,
        ...physicalContext,
        level: "cycle",
        feature: "charge_V_mean",
        group_by: "domain",
        bins: 20,
        clip: false,
      }),
    )
    changeChoice("分布图形", "boxplot")
    expect(screen.queryByRole("spinbutton", { name: "直方图分箱数" })).not.toBeInTheDocument()
  })

  it("waits for a valid bin count before requesting another physical distribution", async () => {
    renderPage()
    await enterAnalysis("物理特征")
    await selectData()
    await clickAnalyze()
    fireEvent.click(await screen.findByRole("tab", { name: "单特征分布" }))
    await waitFor(() => expect(api.domainShiftDistribution).toHaveBeenCalled())
    const calls = vi.mocked(api.domainShiftDistribution).mock.calls.length
    changeNumber("直方图分箱数", "9")
    changeChoice("分布分组", "domain")
    expect(api.domainShiftDistribution).toHaveBeenCalledTimes(calls)
    changeNumber("直方图分箱数", "25")
    await waitFor(() =>
      expect(api.domainShiftDistribution).toHaveBeenLastCalledWith(
        expect.objectContaining({ group_by: "domain", bins: 25 }),
      ),
    )
  })

  it("returns after each analysis and starts the next selected mode without old selections or results", async () => {
    renderPage()
    await enterAnalysis("模型特征")
    await selectExperiment()
    await selectData()
    await startModelAnalysis()
    returnToSelection()
    expect(screen.queryByRole("heading", { name: "t-SNE 联合降维图" })).not.toBeInTheDocument()
    await enterAnalysis("物理特征")
    expect(screen.queryByRole("tab")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "开始分析" })).toBeDisabled()
    expect(
      screen
        .getAllByRole("checkbox", { name: /源数据/ })
        .every((item) => !(item as HTMLInputElement).checked),
    ).toBe(true)
    await selectData()
    await clickAnalyze()
    await screen.findByRole("tab", { name: "数据概览" })
    returnToSelection()
    await enterAnalysis("模型特征")
    await screen.findByRole("option", { name: /源域预训练/ })
    expect(screen.getByRole("combobox", { name: "已完成实验" })).toHaveValue("")
    expect(screen.getByRole("button", { name: "开始分析" })).toBeDisabled()
    expect(screen.queryByRole("heading", { name: "t-SNE 联合降维图" })).not.toBeInTheDocument()
    await selectExperiment()
    await selectData()
    await startModelAnalysis()
    expect(api.domainShiftAnalysis).toHaveBeenCalledTimes(3)
  })
})
