import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { createMemoryRouter, RouterProvider } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { CheckpointBundle, Validation } from "../src/api/types"
import ExperimentEditorPage from "../src/pages/experiment-editor"

vi.mock("../src/api/client", () => ({
  api: {
    components: vi.fn(),
    tasks: vi.fn(),
    splits: vi.fn(),
    resources: vi.fn(),
    experiment: vi.fn(),
    split: vi.fn(),
    checkpoints: vi.fn(),
    checkpoint: vi.fn(),
    federatedSplits: vi.fn(),
    federatedSplit: vi.fn(),
    validate: vi.fn(),
    validateFederated: vi.fn(),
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
  // The page uses useBlocker for its unsaved-changes guard, which needs the
  // same data router the app ships with.
  const router = createMemoryRouter(
    [
      { path: "/experiments/new", element: <ExperimentEditorPage /> },
      { path: "/experiments/:id", element: <p>实验详情页</p> },
    ],
    { initialEntries: [entry] },
  )
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

/** The unified outline shows one section at a time; tests pick what they need. */
function openSection(button: HTMLElement | string | RegExp) {
  fireEvent.click(
    typeof button === "string" || button instanceof RegExp
      ? screen.getByRole("button", { name: button })
      : button,
  )
}

describe("experiment editor", () => {
  beforeEach(() => {
    vi.mocked(api.components).mockRejectedValue(new Error("catalog offline"))
    vi.mocked(api.tasks).mockRejectedValue(new Error("tasks offline"))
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
    vi.mocked(api.validateFederated).mockResolvedValue(validation())
    vi.mocked(api.saveExperiment).mockResolvedValue({
      id: "exp-new",
      name: "Three batteries 实验",
      state: "draft",
      revision: 1,
    } as never)
  })

  it("opens on one card and drafts the train task", async () => {
    renderPage()

    expect(await screen.findByRole("heading", { name: "新建实验" })).toBeInTheDocument()
    expect(await screen.findByDisplayValue("Three batteries 实验")).toBeInTheDocument()
    // The unified outline lists the binding sections and the config scopes together.
    for (const section of ["基本信息", "任务", "数据", "模型", "运行设置"]) {
      expect(screen.getByRole("button", { name: section })).toBeInTheDocument()
    }
    expect(screen.queryByText("校验通过后可保存；运行在实验详情页提交。")).not.toBeInTheDocument()
    openSection("任务")
    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("run")
    expect(screen.getByText("校验通过后可保存；运行在实验详情页提交。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "优化器" })).toBeInTheDocument()
    openSection("数据")
    expect(screen.getByRole("combobox", { name: "数据集" })).toHaveValue("split-a")
    expect(screen.getByText(/组件目录暂不可用/)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^训练/ })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "校验配置" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled()
    expect(screen.queryByRole("button", { name: "保存并提交" })).not.toBeInTheDocument()
  })

  it("lists every task from the training endpoint and treats a custom task as registered", async () => {
    vi.mocked(api.tasks).mockResolvedValue([
      {
        type: "batteryliferun",
        kind: "train",
        requires_checkpoint: false,
        evaluation_only: false,
        schema: {},
      },
      {
        type: "mytask",
        kind: "train",
        requires_checkpoint: false,
        evaluation_only: false,
        schema: {},
      },
    ])
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    openSection("任务")

    expect(screen.getByRole("option", { name: "mytask" })).toBeInTheDocument()
    fireEvent.change(screen.getByRole("combobox", { name: "任务类型" }), {
      target: { value: "task:mytask" },
    })

    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("task:mytask")
    expect(screen.getByText("已注册")).toBeInTheDocument()
    expect(screen.getByText("已注册任务；校验通过后可提交运行。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "优化器" })).toBeInTheDocument()
  })

  it("falls back to the three standard tasks and shows the task-list error once", async () => {
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    openSection("任务")

    const select = screen.getByRole("combobox", { name: "任务类型" })
    expect(select).toHaveValue("run")
    expect(Array.from(select.querySelectorAll("option")).map((option) => option.textContent)).toEqual([
      "训练",
      "微调",
      "评估",
    ])
    expect(screen.getAllByText("任务类型列表加载失败，已使用标准任务。")).toHaveLength(1)

    fireEvent.change(select, { target: { value: "finetune" } })
    expect(screen.getByRole("button", { name: "选择源模型" })).toBeInTheDocument()
    expect(screen.getByText("需选择权重")).toBeInTheDocument()
  })

  it("builds an LPFT draft with a checkpoint requirement from the endpoint", async () => {
    vi.mocked(api.tasks).mockResolvedValue([
      {
        type: "batteryliferun",
        kind: "train",
        requires_checkpoint: false,
        evaluation_only: false,
        schema: {},
      },
      {
        type: "batterylifefinetune",
        kind: "finetune",
        requires_checkpoint: true,
        evaluation_only: false,
        schema: {},
      },
      {
        type: "lpft",
        kind: "finetune",
        requires_checkpoint: true,
        evaluation_only: false,
        schema: {},
      },
      {
        type: "batterylifeevaluate",
        kind: "evaluate",
        requires_checkpoint: true,
        evaluation_only: true,
        schema: {},
      },
    ])
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    openSection("任务")
    expect(screen.getByRole("option", { name: "LPFT 微调" })).toBeInTheDocument()

    fireEvent.change(screen.getByRole("combobox", { name: "任务类型" }), {
      target: { value: "lpft" },
    })

    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("lpft")
    expect(screen.getByRole("button", { name: "选择源模型" })).toBeInTheDocument()
    expect(screen.getByText("需选择权重")).toBeInTheDocument()
    expect(screen.queryByRole("combobox", { name: "微调方式" })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))
    await waitFor(() => expect(api.validate).toHaveBeenCalled())
    const configText = vi.mocked(api.validate).mock.calls.at(-1)?.[0] ?? ""
    expect(configText).toContain("type: lpft")
    expect(configText).toContain("lp_epochs: 10")
    expect(configText).toContain("optimizer_LP")
    expect(configText).toContain("scheduler_FT")
    expect(configText).toContain("early_stop_LP")
    expect(configText).toContain("used_parameters: ALL")
  })

  it("switches the fine-tune preset by editing only the teacher hook and loss", async () => {
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    openSection("任务")
    expect(screen.queryByRole("combobox", { name: "微调方式" })).not.toBeInTheDocument()

    fireEvent.change(screen.getByRole("combobox", { name: "任务类型" }), {
      target: { value: "finetune" },
    })
    const mode = screen.getByRole("combobox", { name: "微调方式" })
    expect(mode).toHaveValue("standard")
    expect(screen.queryByText("教师为「源模型」所选权重。")).not.toBeInTheDocument()

    fireEvent.change(mode, { target: { value: "knowledge" } })
    expect(screen.getByText("教师为「源模型」所选权重。")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))
    await waitFor(() => expect(api.validate).toHaveBeenCalled())
    let configText = vi.mocked(api.validate).mock.calls.at(-1)?.[0] ?? ""
    expect(configText).toContain("teacher_capture")
    expect(configText).toContain("KDRegularization")
    expect(configText).toContain("lambda_kd: 0.1")
    expect(configText).toContain('pretrain_path: "@pretrain_path"')

    fireEvent.change(mode, { target: { value: "l2sp" } })
    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))
    await waitFor(() => expect(vi.mocked(api.validate).mock.calls.length).toBeGreaterThan(1))
    configText = vi.mocked(api.validate).mock.calls.at(-1)?.[0] ?? ""
    expect(configText).toContain("type: L2SP")
    expect(configText).toContain("lambda_sp: 0.1")
    expect(configText).not.toContain("teacher_capture")

    fireEvent.change(mode, { target: { value: "standard" } })
    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))
    await waitFor(() => expect(vi.mocked(api.validate).mock.calls.length).toBeGreaterThan(2))
    configText = vi.mocked(api.validate).mock.calls.at(-1)?.[0] ?? ""
    expect(configText).toContain("loss:\n  type: mse")
    expect(configText).not.toContain("teacher_capture")
    expect(configText).not.toContain("L2SP")
    expect(screen.queryByText("教师为「源模型」所选权重。")).not.toBeInTheDocument()
  })

  it("switches task type without asking when the draft is untouched", async () => {
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    openSection("任务")

    fireEvent.change(screen.getByRole("combobox", { name: "任务类型" }), {
      target: { value: "finetune" },
    })

    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("finetune")
    expect(screen.queryByRole("heading", { name: "切换任务类型" })).not.toBeInTheDocument()
    expect(screen.getByText("需选择权重")).toBeInTheDocument()
    expect(screen.getByText("选择权重后才能运行。")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "保存并提交" })).not.toBeInTheDocument()
  })

  it("asks before replacing an edited config and keeps shared values", async () => {
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    openSection("运行设置")
    fireEvent.change(screen.getByRole("spinbutton", { name: "随机种子" }), { target: { value: "43" } })
    expect(screen.getByRole("button", { name: "优化器" })).toBeInTheDocument()

    openSection("任务")
    fireEvent.change(screen.getByRole("combobox", { name: "任务类型" }), {
      target: { value: "evaluate" },
    })

    expect(screen.getByRole("heading", { name: "切换任务类型" })).toBeInTheDocument()
    expect(screen.getByText(/会保留名称、数据集、种子、设备、模型与数据工厂参数/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "取消" }))
    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("run")

    fireEvent.change(screen.getByRole("combobox", { name: "任务类型" }), {
      target: { value: "evaluate" },
    })
    fireEvent.click(screen.getByRole("button", { name: "切换为评估" }))

    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: "切换任务类型" })).not.toBeInTheDocument()
    })
    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("evaluate")
    openSection("运行设置")
    expect(screen.getByRole("spinbutton", { name: "随机种子" })).toHaveValue(43)
    expect(screen.queryByRole("button", { name: "优化器" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: /评估指标/ })).toBeInTheDocument()
  })

  it("imports YAML and takes its task type", async () => {
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    openSection("任务")
    const text = [
      "mate:",
      "  seed: 9",
      "  device: auto",
      "task:",
      "  type: BatteryLifeEvaluate",
      "datafactory:",
      "  type: BatteryLifeDatasetFactory",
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
    openSection("运行设置")
    expect(screen.getByRole("spinbutton", { name: "随机种子" })).toHaveValue(9)
  })

  it("loads an existing config directly in the same card", async () => {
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
    openSection("任务")
    expect(screen.getByRole("combobox", { name: "任务类型" })).toHaveValue("run")
    openSection("数据")
    expect(screen.getByRole("combobox", { name: "数据集" })).toHaveValue("split-a")
    openSection("运行设置")
    expect(screen.getByRole("spinbutton", { name: "随机种子" })).toHaveValue(7)
  })

  it("shows a draft saved with the retired factory under the DeepPlatform name", async () => {
    vi.mocked(api.experiment).mockResolvedValue({
      id: "exp-legacy",
      name: "旧草稿",
      state: "draft",
      revision: 1,
      config_text:
        "mate:\n  seed: 7\n  device: auto\ndatafactory:\n  type: BatteryLandBatteryLifeDatasetFactory\n  params:\n    dataset: Three batteries\n",
      split_id: "split-a",
    } as never)
    renderPage("/experiments/new?edit=exp-legacy")

    expect(await screen.findByDisplayValue("旧草稿")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "YAML" }))
    await waitFor(() => {
      const shown = document.querySelector(".cm-content")?.textContent ?? ""
      expect(shown).toContain("BatteryLifeDatasetFactory")
      expect(shown).not.toContain("BatteryLandBatteryLifeDatasetFactory")
    })
  })

  it("switches between structured and YAML views without losing edits", async () => {
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    openSection("运行设置")
    fireEvent.change(screen.getByRole("spinbutton", { name: "随机种子" }), { target: { value: "11" } })

    fireEvent.click(screen.getByRole("button", { name: "YAML" }))
    await waitFor(() => {
      expect(document.querySelector(".cm-content")?.textContent).toContain("seed: 11")
    })
    const content = document.querySelector(".cm-content")
    expect(content).not.toBeNull()
    expect(screen.getByText(/不包含在 YAML 文本/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "结构化" }))
    openSection("运行设置")
    expect(screen.getByRole("spinbutton", { name: "随机种子" })).toHaveValue(11)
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
    openSection("运行设置")

    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))
    await waitFor(() => expect(api.validate).toHaveBeenCalled())
    fireEvent.change(screen.getByRole("spinbutton", { name: "随机种子" }), { target: { value: "43" } })
    resolveValidation(validation())
    await waitFor(() => {
      expect(screen.queryByText("配置已通过校验")).not.toBeInTheDocument()
    })
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled()
    expect(screen.queryByRole("button", { name: "保存并提交" })).not.toBeInTheDocument()
    expect(await screen.findByText("配置已变更，请重新校验。")).toBeInTheDocument()
  })

  it("saves only after a runnable validation and leaves running to the experiment page", async () => {
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    const saveButton = screen.getByRole("button", { name: "保存草稿" })
    expect(saveButton).toBeDisabled()

    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))
    expect(await screen.findByText("配置已通过校验")).toBeInTheDocument()
    expect(saveButton).toBeEnabled()
    fireEvent.click(saveButton)

    expect(await screen.findByText("实验详情页")).toBeInTheDocument()
    expect(api.saveExperiment).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Three batteries 实验",
        split_id: "split-a",
        config_text: expect.stringContaining("BatteryLifeRun"),
      }),
    )
  })

  it("allows saving a valid config that cannot run yet", async () => {
    vi.mocked(api.validate).mockResolvedValue(validation(false))
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")

    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))

    expect(await screen.findByText("配置有效，暂不可运行")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeEnabled()
    expect(screen.queryByRole("button", { name: "保存并提交" })).not.toBeInTheDocument()
  })

  it("binds a selected checkpoint and fills the model section from it", async () => {
    renderPage()
    await screen.findByDisplayValue("Three batteries 实验")
    openSection("任务")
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
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }))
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

    openSection(await screen.findByRole("button", { name: "任务" }))
    expect(await screen.findByText(/CALCE CPMLP 权重 · CPMLP/)).toBeInTheDocument()
    expect(screen.getByText("评估只使用所选数据集的测试集。")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))

    expect(await screen.findByText("配置有效，暂不可运行")).toBeInTheDocument()
    expect(screen.getByText(/权重与配置中的模型不匹配/)).toBeInTheDocument()
    expect(screen.getByText(/d_model 形状不符/)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "保存并提交" })).not.toBeInTheDocument()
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
    expect(screen.queryByRole("button", { name: "保存并提交" })).not.toBeInTheDocument()
  })

  it("jumps from a limitation line to the outline section that owns the field", async () => {
    vi.mocked(api.tasks).mockResolvedValue([
      {
        type: "batteryliferun",
        kind: "train",
        requires_checkpoint: false,
        evaluation_only: false,
        schema: {},
      },
      {
        type: "batterylifefederated",
        kind: "federated",
        requires_checkpoint: false,
        evaluation_only: false,
        schema: {},
        federated: {
          runner: "federated",
          strategies: [
            {
              name: "fedavg",
              description: "加权平均。",
              parameters: { type: "object", properties: {}, required: [] },
            },
          ],
        },
      },
    ])
    vi.mocked(api.federatedSplits).mockResolvedValue({
      items: [
        {
          id: "fed-1",
          name: "CALCE 联邦",
          dataset: "Three batteries",
          counts: { clients: 2, members: 2, val: 1, test: 1 },
        },
      ],
      total: 1,
      page: 1,
      page_size: 100,
    } as never)
    vi.mocked(api.validate).mockResolvedValue(
      validation(false, {
        valid: false,
        limitations: ["federated_rounds_invalid"],
      }),
    )
    vi.mocked(api.validateFederated).mockResolvedValue(
      validation(false, {
        valid: false,
        limitations: ["federated_rounds_invalid"],
      }),
    )
    renderPage("/experiments/new?task=federated&federated_split=fed-1")

    await screen.findByDisplayValue("CALCE 联邦 实验")
    fireEvent.click(await screen.findByRole("button", { name: "校验配置" }))
    expect(await screen.findByText("配置未通过校验")).toBeInTheDocument()

    // The 数据 section holds the federated split binding; the field is not
    // visible until the limitation line jumps there.
    fireEvent.click(screen.getByRole("button", { name: "轮数必须是正整数。" }))
    const rounds = await screen.findByRole("textbox", { name: "轮数" })
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("id")).toBe("experiment-federated-rounds")
    })
    expect(rounds.closest('[data-editor-target="rounds"]')).toHaveClass("ring-destructive/30")
  })
})
