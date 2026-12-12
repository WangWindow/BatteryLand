import { screen, within } from "@testing-library/react"
import { Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import ExperimentDetailPage from "../src/pages/experiment-detail"
import { renderWithProviders } from "./render"

vi.mock("../src/api/client", () => ({
  api: {
    experiment: vi.fn(),
    experimentStatus: vi.fn(),
    results: vi.fn(),
    artifacts: vi.fn(),
    checkpoint: vi.fn(),
    federatedSplit: vi.fn(),
    logs: vi.fn(),
    artifactText: vi.fn(),
    submit: vi.fn(),
    stop: vi.fn(),
  },
  download: vi.fn(),
}))

const id = "experiment-next-step"
const timestamp = "2026-12-01T10:00:00Z"

function experiment(state: string, patch: Record<string, unknown> = {}) {
  return {
    id,
    name: "循环寿命模型",
    kind: "train",
    state,
    revision: 1,
    created_at: timestamp,
    requested_device: "auto",
    effective_device: null,
    actual_device: null,
    actual_gpu_uuid: null,
    execution: null,
    collection: { status: "ready", error: null },
    version: 3,
    experiment_id: id,
    config_text: "mate:\n  device: auto\n",
    split_text: "{}",
    split_id: "split-1",
    split_version: 1,
    config_sha256: "config-hash",
    split_sha256: "split-hash",
    config: {},
    split: {},
    split_counts: { train: 4, val: 1, test: 1 },
    receipt: { execution_supported: true },
    provider_commit: "commit",
    checkpoint_id: null,
    federated_split_id: null,
    ...patch,
  }
}

function renderPage(state: string, patch: Record<string, unknown> = {}) {
  vi.mocked(api.experiment).mockResolvedValue(experiment(state, patch) as never)
  vi.mocked(api.experimentStatus).mockResolvedValue({
    id,
    state,
    revision: 1,
    resolved_device: null,
    actual_device: null,
    actual_gpu_uuid: null,
  } as never)
  vi.mocked(api.results).mockResolvedValue({
    available: true,
    version: 1,
    reason: null,
    metrics: [],
    sources: [],
    warnings: [],
    predictions: [],
  } as never)
  vi.mocked(api.artifacts).mockResolvedValue([])
  vi.mocked(api.checkpoint).mockResolvedValue({
    id: "checkpoint-1",
    name: "训练权重",
    model: { type: "CPMLP", params: {} },
    component: null,
    files: [],
  } as never)
  vi.mocked(api.logs).mockResolvedValue({
    stream: "console",
    text: "",
    next_cursor: "0",
    eof: true,
    state,
  } as never)
  return renderWithProviders(
    <Routes>
      <Route path="/experiments/:id" element={<ExperimentDetailPage />} />
    </Routes>,
    { entry: `/experiments/${id}` },
  )
}

describe("experiment detail next steps", () => {
  beforeEach(() => {
    vi.mocked(api.submit).mockReset()
    vi.mocked(api.stop).mockReset()
  })

  it("tells a submittable draft that the next step is 提交训练", async () => {
    renderPage("draft")

    expect(await screen.findByText("草稿已保存 · 下一步：点击页头「提交训练」")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "提交训练" })).toBeEnabled()
    expect(screen.queryByRole("link", { name: "以此为模板新建实验" })).not.toBeInTheDocument()
  })

  it("does not claim a draft is submittable when the receipt says otherwise", async () => {
    renderPage("draft", { receipt: { execution_supported: false } })

    expect(await screen.findByText(/当前配置暂不能提交运行/)).toBeInTheDocument()
    expect(screen.queryByText("草稿已保存 · 下一步：点击页头「提交训练」")).not.toBeInTheDocument()
  })

  it("links a queued experiment to the job queue anchor", async () => {
    renderPage("queued")

    const region = await screen.findByRole("region", { name: "下一步" })
    expect(within(region).getByText("实验已排队")).toBeInTheDocument()
    expect(within(region).getByText("在「调度与资源」的「任务队列」查看位置和资源。")).toBeInTheDocument()
    expect(within(region).getByRole("link", { name: "查看任务队列" })).toHaveAttribute(
      "href",
      "/scheduler#jobs",
    )
  })

  it("moves the succeeded actions into one block above the results", async () => {
    renderPage("succeeded", { checkpoint_id: "checkpoint-1" })

    const region = await screen.findByRole("region", { name: "下一步" })
    expect(within(region).getByText("训练权重已自动登记，可直接用于后续任务。")).toBeInTheDocument()
    expect(within(region).getByRole("link", { name: "查看权重" })).toHaveAttribute(
      "href",
      `/weights?source_experiment_id=${id}`,
    )
    expect(within(region).getByRole("link", { name: "新建微调" })).toHaveAttribute(
      "href",
      "/experiments/new?task=finetune&checkpoint=checkpoint-1",
    )
    expect(within(region).getByRole("link", { name: "新建评估" })).toHaveAttribute(
      "href",
      "/experiments/new?task=evaluate&checkpoint=checkpoint-1",
    )
    expect(within(region).getByRole("link", { name: "单模型预测" })).toHaveAttribute(
      "href",
      `/analysis/single-model?experiment=${id}`,
    )
    expect(within(region).getByRole("button", { name: "导出模型" })).toBeInTheDocument()
    expect(screen.getAllByRole("button", { name: "导出模型" })).toHaveLength(1)
    expect(screen.getByRole("link", { name: "以此为模板新建实验" })).toHaveAttribute(
      "href",
      `/experiments/new?template=${id}`,
    )
  })

  it.each(["failed", "stopped"])("offers the recovery next step for a %s run", async (state) => {
    renderPage(state)

    const region = await screen.findByRole("region", { name: "下一步" })
    expect(within(region).getByText("实验未完成")).toBeInTheDocument()
    expect(within(region).getByText("原实验配置保持不变，可复制后调整再运行。")).toBeInTheDocument()
    expect(within(region).getByRole("link", { name: "编辑配置" })).toHaveAttribute(
      "href",
      `/experiments/new?template=${id}`,
    )
    expect(within(region).queryByRole("link", { name: "按原配置新建实验" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "以此为模板新建实验" })).not.toBeInTheDocument()
  })

  it("keeps 以此为模板新建实验 as the secondary header action in other non-draft states", async () => {
    renderPage("running")

    expect(await screen.findByRole("link", { name: "以此为模板新建实验" })).toHaveAttribute(
      "href",
      `/experiments/new?template=${id}`,
    )
    expect(screen.queryByRole("region", { name: "下一步" })).not.toBeInTheDocument()
  })
})
