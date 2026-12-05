import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api, download } from "../src/api/client"
import type { CheckpointBundle } from "../src/api/types"
import WeightsPage from "../src/pages/weights"

vi.mock("../src/api/client", () => ({
  api: {
    checkpoints: vi.fn(),
    components: vi.fn(),
    experiments: vi.fn(),
    uploadCheckpoint: vi.fn(),
    updateCheckpoint: vi.fn(),
    deleteCheckpoint: vi.fn(),
  },
  download: vi.fn(),
}))

const now = "2026-12-05T10:00:00Z"

const bundle: CheckpointBundle = {
  id: "checkpoint-a",
  name: "CALCE CPMLP 权重",
  description: "第一轮训练",
  origin: "run",
  source_experiment_id: "experiment-source",
  created_at: now,
  component: {
    id: "component-model",
    provider_commit: "commit",
    scope: "model",
    type: "CPMLP",
    source_hash: null,
  },
  model: { type: "CPMLP", params: { d_model: 128 } },
  files: [
    { role: "weights", name: "model.safetensors", sha256: "weights", size: 20 * 1024 },
    { role: "label_scaler", name: "label_scaler", sha256: "label", size: 1024 },
  ],
  experiments: [
    { id: "experiment-a", name: "已有评估", state: "running" },
    { id: "experiment-b", name: "旧微调", state: "succeeded" },
  ],
  weights_sha256: "weights",
  size: 20 * 1024,
}

const uploaded: CheckpointBundle = {
  ...bundle,
  id: "checkpoint-b",
  name: "上传的旧权重",
  description: "",
  origin: "upload",
  source_experiment_id: null,
  files: [{ role: "weights", name: "weights.safetensors", sha256: "other", size: 2048 }],
  experiments: [],
  weights_sha256: "other",
  size: 2048,
}

function LocationDisplay() {
  const location = useLocation()
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>
}

function renderPage(entry = "/weights") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <QueryClientProvider client={client}>
        <Routes>
          <Route path="/weights" element={<WeightsPage />} />
          <Route path="/experiments/new" element={<LocationDisplay />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

describe("weights page", () => {
  beforeEach(() => {
    vi.mocked(api.checkpoints).mockResolvedValue({
      items: [bundle, uploaded],
      total: 2,
      page: 1,
      page_size: 30,
    })
    vi.mocked(api.components).mockResolvedValue([
      {
        id: "component-model",
        scope: "model",
        type: "CPMLP",
        provider_commit: "commit",
        source_hash: null,
        origin: "builtin",
        resource_ref: null,
        schema: null,
      },
    ] as never)
    vi.mocked(api.experiments).mockResolvedValue({
      items: [
        {
          id: "experiment-source",
          name: "训练来源实验",
          kind: "train",
          state: "succeeded",
          revision: 1,
          created_at: now,
          requested_device: "auto",
          effective_device: "cuda:0",
          actual_device: "cuda:0",
          actual_gpu_uuid: null,
          execution: null,
          collection: {},
        },
      ],
      total: 1,
      page: 1,
      page_size: 200,
    })
    vi.mocked(api.uploadCheckpoint).mockResolvedValue(uploaded)
    vi.mocked(api.updateCheckpoint).mockResolvedValue(bundle)
    vi.mocked(api.deleteCheckpoint).mockResolvedValue({ deleted: true })
    vi.mocked(download).mockResolvedValue()
  })

  it("lists bundles across components with source, use count, and the scaler note", async () => {
    renderPage()

    expect(await screen.findByText("CALCE CPMLP 权重")).toBeInTheDocument()
    expect(screen.getByText("第一轮训练")).toBeInTheDocument()
    expect(screen.getByText("上传的旧权重")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "训练来源实验" })).toHaveAttribute(
      "href",
      "/experiments/experiment-source",
    )
    expect(screen.getByText("2 个实验")).toBeInTheDocument()
    expect(screen.getByText("缺 scaler 的权重可用于微调，不能用于评估。")).toBeInTheDocument()
  })

  it("opens 用于新实验 on the evaluate flow with the bundle preselected", async () => {
    renderPage()
    await screen.findByText("CALCE CPMLP 权重")

    const row = screen.getByRole("row", { name: /CALCE CPMLP 权重/ })
    fireEvent.click(within(row).getByRole("button", { name: "用于新实验" }))

    expect(await screen.findByTestId("location")).toHaveTextContent(
      "/experiments/new?task=evaluate&checkpoint=checkpoint-a",
    )
  })

  it("uploads a weights file with a model component and shows the evaluation requirement", async () => {
    renderPage()
    await screen.findByText("CALCE CPMLP 权重")
    fireEvent.click(screen.getByRole("button", { name: "上传权重" }))

    const dialog = await screen.findByRole("dialog", { name: "上传权重" })
    expect(within(dialog).getByText(/评估还需要 label_scaler 和 life_class_scaler/)).toBeInTheDocument()
    fireEvent.change(within(dialog).getByLabelText("模型组件"), {
      target: { value: "component-model" },
    })
    const file = new File(["weights"], "weights.safetensors", { type: "application/octet-stream" })
    fireEvent.change(within(dialog).getByLabelText("权重文件"), { target: { files: [file] } })
    fireEvent.click(within(dialog).getByRole("button", { name: "上传权重" }))

    await waitFor(() =>
      expect(api.uploadCheckpoint).toHaveBeenCalledWith(
        expect.objectContaining({ componentId: "component-model", file }),
      ),
    )
  })

  it("names dependent experiments and shows the resource_in_use conflict on delete", async () => {
    vi.mocked(api.deleteCheckpoint).mockRejectedValue(
      new Error("A queued or running experiment still uses this checkpoint: 已有评估"),
    )
    renderPage()
    await screen.findByText("CALCE CPMLP 权重")

    await userEvent.click(screen.getByRole("button", { name: "权重操作：CALCE CPMLP 权重" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除权重" }))

    const dialog = await screen.findByRole("dialog", { name: "删除权重" })
    expect(within(dialog).getByText("已有评估")).toBeInTheDocument()
    expect(within(dialog).getByText("运行中")).toBeInTheDocument()
    expect(within(dialog).getByText(/排队或运行中的实验会阻止删除/)).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole("button", { name: "删除权重" }))
    expect(await within(dialog).findByText(/queued or running experiment/)).toBeInTheDocument()
  })

  it("edits the name and description", async () => {
    renderPage()
    await screen.findByText("CALCE CPMLP 权重")
    await userEvent.click(screen.getByRole("button", { name: "权重操作：CALCE CPMLP 权重" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "编辑信息" }))

    const dialog = await screen.findByRole("dialog", { name: "编辑权重信息" })
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "新名称" } })
    fireEvent.change(within(dialog).getByLabelText("说明"), { target: { value: "新说明" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() =>
      expect(api.updateCheckpoint).toHaveBeenCalledWith("checkpoint-a", {
        name: "新名称",
        description: "新说明",
      }),
    )
  })
})
