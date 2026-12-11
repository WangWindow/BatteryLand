import { QueryClient } from "@tanstack/react-query"
import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import { createMemoryRouter, RouterProvider } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { CheckpointBundle, Validation } from "../src/api/types"
import {
  type EditorController,
  useExperimentEditor,
} from "../src/features/experiment-editor/use-experiment-editor"
import { nodeify, parseYamlDocument, serializeYaml } from "../src/lib/config-document"
import { readExperimentMetadata, updateExperimentMetadata } from "../src/lib/experiment-document"
import ExperimentEditorPage from "../src/pages/experiment-editor"
import { renderWithProviders } from "./render"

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

const federatedSplit = {
  id: "fed-a",
  name: "CALCE 联邦划分",
  dataset: "CALCE",
  base_split_id: "split-a",
  base_split_version: 3,
  content_hash: "content-hash",
  method: "random" as const,
  seed: 7,
  client_count: 2,
  ratio: null,
  alpha: null,
  revision: 1,
  counts: { clients: 2, members: 4, val: 1, test: 1 },
  created_at: "2026-12-05T10:00:00Z",
  updated_at: "2026-12-05T10:00:00Z",
}

const checkpoint: CheckpointBundle = {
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

const tasks = [
  {
    type: "BatteryLifeRun",
    kind: "train" as const,
    requires_checkpoint: false,
    evaluation_only: false,
    schema: {},
  },
  {
    type: "BatteryLifeFinetune",
    kind: "finetune" as const,
    requires_checkpoint: true,
    evaluation_only: false,
    schema: {},
  },
  {
    type: "BatteryLifeEvaluate",
    kind: "evaluate" as const,
    requires_checkpoint: true,
    evaluation_only: true,
    schema: {},
  },
  {
    type: "BatteryLifeFederated",
    kind: "federated" as const,
    requires_checkpoint: false,
    evaluation_only: false,
    schema: {},
    federated: { runner: "federated", strategies: [] },
  },
]

function validation(patch: Partial<Validation> = {}): Validation {
  return {
    valid: true,
    config: {},
    split: {},
    split_text: "{}",
    split_id: "split-a",
    split_version: 3,
    receipt: {},
    execution_supported: true,
    limitations: [],
    checkpoint: null,
    ...patch,
  }
}

function splitPage() {
  return { items: [split], total: 1, page: 1, page_size: 100 }
}

function federatedPage() {
  return { items: [federatedSplit], total: 1, page: 1, page_size: 100 }
}

function renderPage(entry = "/experiments/new") {
  const router = createMemoryRouter(
    [
      { path: "/experiments/new", element: <ExperimentEditorPage /> },
      { path: "/experiments/:id", element: <p>实验详情页</p> },
    ],
    { initialEntries: [entry] },
  )
  return renderWithProviders(<RouterProvider router={router} />, { router: false })
}

let currentEditor: EditorController | null = null

function CaptureEditor() {
  currentEditor = useExperimentEditor()
  return null
}

function renderEditorController(entry = "/experiments/new") {
  currentEditor = null
  const router = createMemoryRouter(
    [
      { path: "/experiments/new", element: <CaptureEditor /> },
      { path: "/experiments/:id", element: <p>实验详情页</p> },
    ],
    { initialEntries: [entry] },
  )
  const view = renderWithProviders(<RouterProvider router={router} />, {
    router: false,
    client: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  })
  const editor = new Proxy({} as EditorController, {
    get(_target, property) {
      if (!currentEditor) throw new Error("Editor controller has not mounted")
      return Reflect.get(currentEditor, property)
    },
  })
  return {
    ...view,
    editor,
  }
}

function setYamlValues(editor: EditorController, values: Array<{ path: string[]; value: unknown }>) {
  const parsed = parseYamlDocument(editor.configText)
  if (parsed.error) throw parsed.error
  const document = parsed.document.clone()
  for (const { path, value } of values) document.setIn(path, nodeify(document, value))
  editor.updateConfig(serializeYaml(document))
}

function shownYaml() {
  return document.querySelector(".cm-content")?.textContent ?? ""
}

function nestedValue(value: unknown, ...path: string[]): unknown {
  return path.reduce<unknown>((current, key) => {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined
    return (current as Record<string, unknown>)[key]
  }, value)
}

describe("YAML experiment editor", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.components).mockResolvedValue([])
    vi.mocked(api.tasks).mockResolvedValue(tasks)
    vi.mocked(api.splits).mockResolvedValue(splitPage() as never)
    vi.mocked(api.resources).mockResolvedValue([])
    vi.mocked(api.federatedSplits).mockResolvedValue(federatedPage() as never)
    vi.mocked(api.federatedSplit).mockResolvedValue(federatedSplit as never)
    vi.mocked(api.split).mockResolvedValue(split as never)
    vi.mocked(api.checkpoints).mockResolvedValue({
      items: [checkpoint],
      total: 1,
      page: 1,
      page_size: 200,
    })
    vi.mocked(api.checkpoint).mockResolvedValue(checkpoint)
    vi.mocked(api.validate).mockResolvedValue(validation())
    vi.mocked(api.validateFederated).mockResolvedValue(validation())
    vi.mocked(api.saveExperiment).mockResolvedValue({
      id: "exp-new",
      name: "Experiment",
      state: "draft",
      revision: 1,
    } as never)
    vi.mocked(api.updateExperiment).mockResolvedValue({
      id: "exp-existing",
      name: "Experiment",
      state: "draft",
      revision: 2,
    } as never)
  })

  it("starts with editable YAML and split candidates without query parameters or parallel forms", async () => {
    renderPage()

    expect(await screen.findByRole("heading", { name: "新建实验" })).toBeInTheDocument()
    expect(screen.getByRole("textbox", { name: "YAML 配置编辑器" })).toBeInTheDocument()
    expect(await screen.findByRole("button", { name: "Three batteries · v3" })).toBeInTheDocument()
    await waitFor(() => expect(shownYaml()).toContain("batteryland:"))
    expect(shownYaml()).toContain("datafactory:")
    expect(screen.queryByLabelText("实验名称")).not.toBeInTheDocument()
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Three batteries · v3" }))
    await waitFor(() => expect(shownYaml()).toContain("id: split-a"))
    expect(shownYaml()).toContain("version: 3")
    expect(shownYaml()).toContain('dataset: "Three batteries"')
  })

  it("hydrates an older saved draft once and keeps its name and split in YAML", async () => {
    vi.mocked(api.experiment).mockResolvedValue({
      id: "exp-existing",
      name: "已有实验",
      state: "draft",
      revision: 1,
      config_text: "mate:\n  seed: 7\n  device: auto\n",
      split_id: "split-a",
      split_version: 3,
      federated_split_id: null,
      checkpoint_id: null,
    } as never)
    renderPage("/experiments/new?edit=exp-existing")

    expect(await screen.findByRole("heading", { name: "编辑实验配置" })).toBeInTheDocument()
    await waitFor(() => expect(shownYaml()).toContain("name: 已有实验"))
    expect(shownYaml()).toContain("id: split-a")
    expect(shownYaml()).toContain("version: 3")
    expect(shownYaml()).toContain("seed: 7")
    expect(screen.queryByLabelText("实验名称")).not.toBeInTheDocument()
  })

  it("preserves BatteryLand bindings when importing provider-only YAML", async () => {
    const { editor } = renderEditorController("/experiments/new?split=split-a")
    await waitFor(() => expect(editor.configText).toContain("batteryland:"))
    const imported = [
      "mate:",
      "  seed: 9",
      "  device: auto",
      "task:",
      "  type: BatteryLifeEvaluate",
      "datafactory:",
      "  type: BatteryLifeDatasetFactory",
      "  params:",
      "    dataset: Three batteries",
    ].join("\n")

    await act(async () => {
      await editor.chooseImport(new File([imported], "evaluate.yaml", { type: "application/yaml" }))
    })
    expect(editor.importPreview?.includesMetadata).toBe(false)
    act(() => editor.applyImport())

    const metadata = readExperimentMetadata(parseYamlDocument(editor.configText).value)
    expect(metadata.name).toBe("Three batteries 实验")
    expect(metadata.split).toEqual({ id: "split-a", version: 3 })
    expect(editor.configText).toContain("seed: 9")
    expect(editor.configText).toContain("BatteryLifeEvaluate")
  })

  it("prefills task, split and checkpoint from the URL and uses that checkpoint for validation", async () => {
    const { editor } = renderEditorController(
      "/experiments/new?split=split-a&task=evaluate&checkpoint=checkpoint-a",
    )
    await waitFor(() => expect(editor.configText).toContain("BatteryLifeEvaluate"))
    expect(editor.configText).toContain("checkpoint: checkpoint-a")
    expect(editor.configText).toContain("d_model: 64")

    act(() => editor.validateCurrent())
    await waitFor(() => expect(api.validate).toHaveBeenCalled())
    const call = vi.mocked(api.validate).mock.calls.at(-1)
    expect(call?.[1]).toBe("split-a")
    expect(call?.[2]).toBe(3)
    expect(call?.[3]).toBe("checkpoint-a")
    expect(call?.[0]).toContain("checkpoint: checkpoint-a")
  })

  it("chooses federated validation from YAML metadata rather than task type", async () => {
    const { editor } = renderEditorController("/experiments/new?task=federated&federated_split=fed-a")
    await waitFor(() => expect(editor.configText).toContain("federated_split: fed-a"))
    expect(editor.configText).toContain("dataset: CALCE")
    expect(readExperimentMetadata(parseYamlDocument(editor.configText).value).split).toBeNull()

    act(() => editor.validateCurrent())
    await waitFor(() => expect(api.validateFederated).toHaveBeenCalled())
    expect(vi.mocked(api.validateFederated).mock.calls.at(-1)?.[1]).toBe("fed-a")
    expect(api.validate).not.toHaveBeenCalled()
  })

  it("converts an untouched run draft to fine-tune while preserving native shared YAML", async () => {
    const { editor } = renderEditorController("/experiments/new?split=split-a")
    await waitFor(() => expect(editor.configText).toContain("BatteryLifeRun"))

    act(() => editor.requestTaskTemplate("BatteryLifeFinetune"))
    await waitFor(() => expect(editor.configText).toContain("BatteryLifeFinetune"))
    const converted = parseYamlDocument(editor.configText).value
    expect(nestedValue(converted, "mate", "seed")).toBe(42)
    expect(nestedValue(converted, "datafactory", "params", "dataset")).toBe("Three batteries")
    expect(nestedValue(converted, "model", "params", "d_model")).toBe(128)
    expect(nestedValue(converted, "batteryland", "split")).toEqual({ id: "split-a", version: 3 })
    expect(nestedValue(converted, "optimizers", "params", "lr")).toBe("@lr")
  })

  it("holds a dirty run-to-federated template until confirmation and then preserves edits", async () => {
    const { editor } = renderEditorController("/experiments/new?split=split-a")
    await waitFor(() => expect(editor.configText).toContain("BatteryLifeRun"))
    act(() => {
      setYamlValues(editor, [
        { path: ["mate", "seed"], value: 19 },
        { path: ["model", "params", "d_ff"], value: 333 },
        { path: ["datafactory", "params", "batch_size"], value: 5 },
      ])
    })
    await waitFor(() => expect(editor.dirty).toBe(true))
    const authoredYaml = editor.configText

    act(() => editor.requestTaskTemplate("BatteryLifeFederated"))
    await waitFor(() => expect(editor.pendingTaskTemplate).toBe("BatteryLifeFederated"))
    expect(editor.configText).toBe(authoredYaml)
    expect(editor.configText).toContain("BatteryLifeRun")

    act(() => editor.setPendingTaskTemplate(null))
    expect(editor.configText).toBe(authoredYaml)
    act(() => editor.requestTaskTemplate("BatteryLifeFederated"))
    await waitFor(() => expect(editor.pendingTaskTemplate).toBe("BatteryLifeFederated"))
    act(() => editor.applyPendingTaskTemplate())

    await waitFor(() => expect(editor.configText).toContain("BatteryLifeFederated"))
    const converted = parseYamlDocument(editor.configText).value
    expect(nestedValue(converted, "mate", "seed")).toBe(19)
    expect(nestedValue(converted, "model", "params", "d_ff")).toBe(333)
    expect(nestedValue(converted, "datafactory", "params", "batch_size")).toBe(5)
    // The task template does not silently change the request's split binding.
    expect(nestedValue(converted, "batteryland", "split")).toEqual({ id: "split-a", version: 3 })
    expect(nestedValue(converted, "task", "params", "strategy")).toBeDefined()
  })

  it("keeps a manually edited task type and offers conversion against the original template", async () => {
    const { editor } = renderEditorController("/experiments/new?split=split-a")
    await waitFor(() => expect(editor.configText).toContain("BatteryLifeRun"))
    act(() => setYamlValues(editor, [{ path: ["model", "params", "d_model"], value: 71 }]))
    await waitFor(() => expect(editor.dirty).toBe(true))
    act(() => setYamlValues(editor, [{ path: ["task", "type"], value: "BatteryLifeFinetune" }]))
    await waitFor(() => expect(editor.taskTemplateNeeded).toBe(true))
    act(() => editor.requestTaskTemplate(editor.currentTaskType, editor.baselineTaskType))
    await waitFor(() => expect(editor.pendingTaskTemplate).toBe("BatteryLifeFinetune"))
    expect(editor.configText).toContain("BatteryLifeFinetune")
    expect(nestedValue(parseYamlDocument(editor.configText).value, "model", "params", "d_model")).toBe(71)
    act(() => editor.applyPendingTaskTemplate())
    await waitFor(() => expect(editor.pendingTaskTemplate).toBeNull())
    expect(nestedValue(parseYamlDocument(editor.configText).value, "model", "params", "d_model")).toBe(71)
  })

  it("sends the exact YAML name and metadata-derived split when validating and saving", async () => {
    const { editor } = renderEditorController("/experiments/new?split=split-a")
    await waitFor(() => expect(editor.configText).toContain("batteryland:"))
    act(() => {
      editor.updateConfig(
        updateExperimentMetadata(editor.configText, {
          name: "  exact YAML name  ",
          split: { id: "split-a", version: 3 },
        }),
      )
    })
    await waitFor(() => expect(editor.metadata.name).toBe("  exact YAML name  "))

    act(() => editor.validateCurrent())
    await waitFor(() => expect(api.validate).toHaveBeenCalled())
    await waitFor(() => expect(editor.validation).toBeDefined())
    const validationCall = vi.mocked(api.validate).mock.calls.at(-1)
    expect(validationCall?.[0]).toContain('name: "  exact YAML name  "')
    expect(validationCall?.[1]).toBe("split-a")
    expect(validationCall?.[2]).toBe(3)

    await act(async () => {
      editor.save.mutate()
    })
    await waitFor(() => expect(api.saveExperiment).toHaveBeenCalled())
    expect(api.saveExperiment).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "  exact YAML name  ",
        split_id: "split-a",
        split_version: 3,
        config_text: expect.stringContaining('name: "  exact YAML name  "'),
      }),
    )
  })

  it("shows a YAML-only editor without the retired structured controls", async () => {
    renderPage("/experiments/new?split=split-a")
    await screen.findByRole("textbox", { name: "YAML 配置编辑器" })
    expect(await screen.findByRole("button", { name: "保存草稿" })).toBeDisabled()

    // The form-less page still exposes one editor and the inspector, not the
    // retired task/data/configuration controls.
    expect(screen.getByRole("complementary", { name: "YAML 提示和检查" })).toBeInTheDocument()
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "结构化" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "YAML" })).not.toBeInTheDocument()
  })
})
