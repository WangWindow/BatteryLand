import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { CheckpointBundle, Validation } from "../src/api/types"
import ExperimentEditorPage from "../src/pages/experiment-editor"

vi.mock("../src/api/client", () => ({
  api: {
    components: vi.fn(),
    splits: vi.fn(),
    resources: vi.fn(),
    experiment: vi.fn(),
    split: vi.fn(),
    checkpoints: vi.fn(),
    checkpoint: vi.fn(),
    validate: vi.fn(),
    saveExperiment: vi.fn(),
    updateExperiment: vi.fn(),
    submit: vi.fn(),
  },
}))

const split = {
  id: "split-a",
  name: "Three batteries",
  version: 3,
  counts: { train: 2, val: 1, test: 1 },
  execution_ready: true,
}

const bundle: CheckpointBundle = {
  id: "checkpoint-a",
  name: "CALCE CPMLP 权重",
  description: "",
  origin: "run",
  source_experiment_id: "experiment-source",
  created_at: "2026-12-05T10:00:00Z",
  component: {
    id: "component-model",
    provider_commit: "commit",
    scope: "model",
    type: "CPMLP",
    source_hash: null,
  },
  model: {
    type: "CPMLP",
    params: {
      d_ff: 256,
      d_model: 64,
      charge_discharge_length: 300,
      early_cycle_threshold: 100,
      dropout: 0,
      e_layers: 4,
      d_layers: 2,
    },
  },
  files: [
    { role: "weights", name: "model.safetensors", sha256: "weights", size: 1000 },
    { role: "label_scaler", name: "label_scaler", sha256: "label", size: 10 },
    { role: "life_class_scaler", name: "life_class_scaler", sha256: "life", size: 10 },
  ],
  experiments: [],
  weights_sha256: "weights",
  size: 1000,
}

function validation(executionSupported = true, patch: Partial<Validation> = {}): Validation {
  return {
    valid: true,
    config: {},
    split: {},
    split_text: "{}",
    split_id: "split-a",
    split_version: 3,
    receipt: {},
    execution_supported: executionSupported,
    limitations: executionSupported ? [] : ["checkpoint_required"],
    checkpoint: null,
    ...patch,
  }
}

function renderPage(entry = "/experiments/new?split=split-a") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <QueryClientProvider client={client}>
        <Routes>
          <Route path="/experiments/new" element={<ExperimentEditorPage />} />
          <Route path="/experiments/:id" element={<p>实验详情页</p>} />
        </Routes>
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
    vi.mocked(api.checkpoints).mockResolvedValue({
      items: [bundle],
      total: 1,
      page: 1,
      page_size: 200,
    })
    vi.mocked(api.checkpoint).mockResolvedValue(bundle)
    vi.mocked(api.validate).mockResolvedValue(validation())
    vi.mocked(api.saveExperiment).mockResolvedValue({
      id: "exp-new",
      name: "Three batteries 实验",
      state: "draft",
      revision: 1,
    } as never)
    vi.mocked(api.submit).mockResolvedValue({
      id: "exp-new",
      name: "Three batteries 实验",
      state: "queued",
      revision: 2,
    } as never)
  })

  it("opens on one screen and drafts the train task", async () => {
    renderPage()

    expect(await screen.findByRole("heading", { name: "新建实验" })).toBeInTheDocument()
    expect(await screen.findByDisplayValue("Three batteries 实验")).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("run")
    expect(screen.getByRole("combobox", { name: "数据集" })).toHaveValue("split-a")
    expect(screen.getByText("校验通过后可保存并提交运行。")).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "运行设置" })).toBeInTheDocument()
    expect(screen.getByText(/组件目录暂不可用/)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^训练/ })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "校验配置" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "保存并提交" })).toBeDisabled()
  })

  it("lists every registered task type and treats a custom task as runnable", async () => {
    vi.mocked(api.components).mockResolvedValue([
      { id: "task-run", scope: "task", type: "BatteryLifeRun" },
      { id: "task-custom", scope: "task", type: "MyTask" },
    ] as never)
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")

    fireEvent.change(screen.getByRole("combobox", { name: "任务类型" }), {
      target: { value: "task:MyTask" },
    })

    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("task:MyTask")
    expect(screen.getByText("已注册")).toBeInTheDocument()
    expect(screen.getByText("已注册任务；校验通过后可提交运行。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "优化器" })).toBeInTheDocument()
  })

  it("switches task type without asking when the draft is untouched", async () => {
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")

    fireEvent.change(screen.getByRole("combobox", { name: "任务类型" }), {
      target: { value: "finetune" },
    })

    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("finetune")
    expect(screen.queryByRole("heading", { name: "切换任务类型" })).not.toBeInTheDocument()
    expect(screen.getByText("需选择权重")).toBeInTheDocument()
    expect(screen.getByText("选择权重后才能运行。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "保存并提交" })).toBeDisabled()
  })

  it("asks before replacing an edited config and keeps shared values", async () => {
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    fireEvent.change(screen.getByRole("spinbutton", { name: "随机种子" }), { target: { value: "43" } })
    expect(screen.getByRole("button", { name: "优化器" })).toBeInTheDocument()

    fireEvent.change(screen.getByRole("combobox", { name: "任务类型" }), {
      target: { value: "evaluate" },
    })

    expect(screen.getByRole("heading", { name: "切换任务类型" })).toBeInTheDocument()
    expect(screen.getByText(/会保留名称、数据集、种子、设备、模型与数据工厂参数/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "取消" }))
    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("run")
    expect(screen.getByRole("spinbutton", { name: "随机种子" })).toHaveValue(43)

    fireEvent.change(screen.getByRole("combobox", { name: "任务类型" }), {
      target: { value: "evaluate" },
    })
    fireEvent.click(screen.getByRole("button", { name: "切换为评估" }))

    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: "切换任务类型" })).not.toBeInTheDocument()
    })
    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("evaluate")
    expect(screen.getByRole("spinbutton", { name: "随机种子" })).toHaveValue(43)
    expect(screen.queryByRole("button", { name: "优化器" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: /评估指标/ })).toBeInTheDocument()
  })

  it("imports YAML and takes its task type", async () => {
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    const text = [
      "mate:",
      "  seed: 9",
      "  device: auto",
      "task:",
      "  type: BatteryLifeEvaluate",
      "datafactory:",
      "  type: BatteryLandBatteryLifeDatasetFactory",
      "  params:",
      "    dataset: Three batteries",
      "",
    ].join("\n")

    fireEvent.change(screen.getByLabelText("导入 YAML 配置"), {
      target: { files: [new File([text], "evaluate.yaml", { type: "application/yaml" })] },
    })

    expect(await screen.findByText(/导入 evaluate.yaml/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "应用" }))

    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("evaluate")
    expect(screen.getByText("需选择权重")).toBeInTheDocument()
    expect(screen.getByRole("spinbutton", { name: "随机种子" })).toHaveValue(9)
  })

  it("loads an existing config directly in the same screen", async () => {
    vi.mocked(api.experiment).mockResolvedValue({
      id: "exp-existing",
      name: "已有实验",
      state: "draft",
      revision: 1,
      config_text: "mate:\n  seed: 7\n  device: auto\n",
      split_id: "split-a",
    } as never)
    renderPage("/experiments/new?edit=exp-existing")

    expect(await screen.findByRole("heading", { name: "编辑实验配置" })).toBeInTheDocument()
    expect(await screen.findByDisplayValue("已有实验")).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("run")
    expect(screen.getByRole("combobox", { name: "数据集" })).toHaveValue("split-a")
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
    await screen.findByDisplayValue("Three batteries 实验")

    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))
    await waitFor(() => expect(api.validate).toHaveBeenCalled())
    fireEvent.change(screen.getByRole("spinbutton", { name: "随机种子" }), { target: { value: "43" } })
    resolveValidation(validation())
    await waitFor(() => {
      expect(screen.queryByText("配置已通过校验")).not.toBeInTheDocument()
    })
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "保存并提交" })).toBeDisabled()
    expect(await screen.findByText("配置已变更，请重新校验。")).toBeInTheDocument()
  })

  it("enables save and submit only after a runnable validation and submits the saved draft", async () => {
    const order: string[] = []
    vi.mocked(api.saveExperiment).mockImplementation(async (body) => {
      order.push("save")
      return {
        id: "exp-new",
        name: body.name,
        state: "draft",
        revision: 1,
      } as never
    })
    vi.mocked(api.submit).mockImplementation(async (id) => {
      order.push("submit")
      return { id, name: "Three batteries 实验", state: "queued", revision: 2 } as never
    })
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    expect(screen.getByRole("button", { name: "保存并提交" })).toBeDisabled()

    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))
    expect(await screen.findByText("配置已通过校验")).toBeInTheDocument()
    const submit = screen.getByRole("button", { name: "保存并提交" })
    expect(submit).toBeEnabled()
    fireEvent.click(submit)

    expect(await screen.findByText("实验详情页")).toBeInTheDocument()
    expect(order).toEqual(["save", "submit"])
    expect(api.saveExperiment).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Three batteries 实验",
        split_id: "split-a",
        config_text: expect.stringContaining("BatteryLifeRun"),
      }),
    )
    expect(api.submit).toHaveBeenCalledWith("exp-new")
  })

  it("keeps save and submit disabled when validation says the config cannot run", async () => {
    vi.mocked(api.validate).mockResolvedValue(validation(false))
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")

    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))

    expect(await screen.findByText("配置有效，暂不可运行")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "保存并提交" })).toBeDisabled()
  })

  it("binds a selected checkpoint and fills the model section from it", async () => {
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    fireEvent.change(screen.getByRole("combobox", { name: "任务类型" }), {
      target: { value: "evaluate" },
    })

    fireEvent.click(screen.getByRole("button", { name: "选择源模型" }))
    expect(await screen.findByRole("heading", { name: "选择源模型" })).toBeInTheDocument()
    fireEvent.click(await screen.findByRole("button", { name: /CALCE CPMLP 权重/ }))

    expect(await screen.findByText(/CALCE CPMLP 权重 · CPMLP/)).toBeInTheDocument()
    expect(screen.getByText("可运行")).toBeInTheDocument()
    expect(screen.getByText("评估只使用所选数据集的测试集。")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))
    await waitFor(() => expect(api.validate).toHaveBeenCalled())
    expect(vi.mocked(api.validate).mock.calls.at(-1)?.[3]).toBe("checkpoint-a")

    expect(await screen.findByText("配置已通过校验")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "保存并提交" }))
    expect(await screen.findByText("实验详情页")).toBeInTheDocument()
    expect(api.saveExperiment).toHaveBeenCalledWith(
      expect.objectContaining({
        checkpoint_id: "checkpoint-a",
        config_text: expect.stringContaining("d_model: 64"),
      }),
    )
  })

  it("preselects a checkpoint from the URL and reports model differences", async () => {
    vi.mocked(api.validate).mockResolvedValue(
      validation(false, {
        limitations: ["checkpoint_model_mismatch"],
        checkpoint: {
          id: "checkpoint-a",
          matches: false,
          differences: [{ name: "d_model", reason: "shape", expected: [128], actual: [64] }],
          missing_scalers: [],
        },
      }),
    )
    renderPage("/experiments/new?split=split-a&task=evaluate&checkpoint=checkpoint-a")

    expect(await screen.findByText(/CALCE CPMLP 权重 · CPMLP/)).toBeInTheDocument()
    expect(screen.getByText("评估只使用所选数据集的测试集。")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))

    expect(await screen.findByText("配置有效，暂不可运行")).toBeInTheDocument()
    expect(screen.getByText(/权重与配置中的模型不匹配/)).toBeInTheDocument()
    expect(screen.getByText(/d_model 形状不符/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "保存并提交" })).toBeDisabled()
  })

  it("names disabled and deleted components with a link to the library", async () => {
    vi.mocked(api.validate).mockResolvedValue(
      validation(false, {
        valid: false,
        limitations: ["component_disabled", "component_deleted"],
        limitation_details: [
          { code: "component_disabled", message: "backend text", scope: "model", type: "CPMLP" },
          { code: "component_deleted", message: "backend text", scope: "metric", type: "mape" },
        ],
      }),
    )
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    fireEvent.click(await screen.findByRole("button", { name: "校验配置" }))

    expect(await screen.findByText("配置未通过校验")).toBeInTheDocument()
    expect(screen.getByText("组件 模型 CPMLP 已禁用。")).toBeInTheDocument()
    expect(screen.getByText("组件 评估指标 mape 已删除。")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "前往组件库启用" })).toHaveAttribute("href", "/components")
    expect(screen.getByRole("link", { name: "前往组件库恢复" })).toHaveAttribute("href", "/components")
    expect(screen.getByRole("button", { name: "保存并提交" })).toBeDisabled()
  })
})
