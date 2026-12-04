import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { Validation } from "../src/api/types"
import ExperimentEditorPage from "../src/pages/experiment-editor"

vi.mock("../src/api/client", () => ({
  api: {
    components: vi.fn(),
    splits: vi.fn(),
    resources: vi.fn(),
    experiment: vi.fn(),
    split: vi.fn(),
    validate: vi.fn(),
    saveExperiment: vi.fn(),
    updateExperiment: vi.fn(),
  },
}))

const split = {
  id: "split-a",
  name: "Three batteries",
  version: 3,
  counts: { train: 2, val: 1, test: 1 },
  execution_ready: true,
}

function renderPage(entry = "/experiments/new?split=split-a") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <QueryClientProvider client={client}>
        <ExperimentEditorPage />
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

describe("experiment editor", () => {
  beforeEach(() => {
    vi.mocked(api.components).mockRejectedValue(new Error("catalog offline"))
    vi.mocked(api.splits).mockResolvedValue({
      items: [split],
      total: 1,
      page: 1,
      page_size: 100,
    } as never)
    vi.mocked(api.resources).mockResolvedValue([])
  })

  it("starts with the task chooser and drafts the train task after choosing it", async () => {
    renderPage()

    expect(await screen.findByRole("button", { name: /^训练/ })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /^微调/ })).toBeInTheDocument()
    expect(screen.queryByRole("combobox", { name: "数据集" })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: /^训练/ }))

    expect(await screen.findByDisplayValue("Three batteries 实验")).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "数据集" })).toHaveValue("split-a")
    expect(screen.getByRole("button", { name: "保存实验" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "校验配置" })).toBeInTheDocument()
    expect(screen.getByText(/组件目录暂不可用/)).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "运行设置" })).toBeInTheDocument()
  })

  it("generates a fine-tune draft with training components and no checkpoint path", async () => {
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: /^微调/ }))

    await screen.findByDisplayValue("Three batteries 实验")
    fireEvent.click(screen.getByRole("button", { name: /^任务/ }))
    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("BatteryLifeFinetune")
    expect(screen.getByText("需权重")).toBeInTheDocument()
    expect(screen.getAllByText(/保存草稿不受影响/).length).toBeGreaterThan(0)
    expect(screen.getByRole("button", { name: "优化器" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "学习率调度" })).toBeInTheDocument()
  })

  it("generates an evaluate draft without optimizer, scheduler or loss", async () => {
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: /^评估/ }))

    await screen.findByDisplayValue("Three batteries 实验")
    fireEvent.click(screen.getByRole("button", { name: /^任务/ }))
    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("BatteryLifeEvaluate")
    expect(screen.queryByRole("button", { name: "优化器" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "学习率调度" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "损失函数" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: /评估指标/ })).toBeInTheDocument()
  })

  it("loads an existing config directly without the task chooser", async () => {
    vi.mocked(api.experiment).mockResolvedValue({
      id: "exp-existing",
      name: "已有实验",
      state: "draft",
      revision: 1,
      config_text: "mate:\n  seed: 7\n",
      split_id: "split-a",
    } as never)
    renderPage("/experiments/new?edit=exp-existing")

    expect(await screen.findByRole("heading", { name: "编辑实验配置" })).toBeInTheDocument()
    expect(await screen.findByDisplayValue("已有实验")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^训练/ })).not.toBeInTheDocument()
    expect(screen.getByRole("spinbutton", { name: "随机种子" })).toHaveValue(7)
  })

  it("ignores a validation success that arrives after the config changed", async () => {
    let resolveValidation: (value: Validation) => void = () => undefined
    vi.mocked(api.validate).mockReturnValue(
      new Promise((resolve) => {
        resolveValidation = resolve
      }),
    )
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: /^训练/ }))
    await screen.findByDisplayValue("Three batteries 实验")

    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))
    await waitFor(() => expect(api.validate).toHaveBeenCalled())
    fireEvent.change(screen.getByRole("spinbutton", { name: "随机种子" }), { target: { value: "43" } })
    resolveValidation({
      valid: true,
      config: {},
      split: {},
      split_text: "{}",
      split_id: "split-a",
      split_version: 3,
      receipt: {},
      execution_supported: true,
      limitations: [],
    })
    await waitFor(() => {
      expect(screen.queryByText("配置已通过校验")).not.toBeInTheDocument()
    })
    expect(screen.getByRole("button", { name: "保存实验" })).toBeDisabled()
  })
})
