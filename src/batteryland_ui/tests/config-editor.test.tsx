import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { useState } from "react"
import { describe, expect, it, vi } from "vitest"
import { parse } from "yaml"
import { api } from "../src/api/client"
import type { Component } from "../src/api/types"
import { ConfigOutline } from "../src/features/experiment-editor/config-outline"

vi.mock("../src/api/client", () => ({
  api: {
    componentSchema: vi.fn().mockResolvedValue({
      scope: "datafactory",
      type: "batterylifedatasetfactory",
      params: [
        {
          name: "eval_cycle_max",
          annotation: "int",
          required: true,
          has_default: false,
          configurable: true,
        },
        {
          name: "batch_size",
          annotation: "int",
          required: false,
          has_default: true,
          default: 16,
          default_serializable: true,
          configurable: true,
        },
        {
          name: "split_file",
          annotation: "str | None",
          required: false,
          has_default: true,
          default: null,
          default_serializable: true,
          configurable: false,
        },
      ],
      defaults: { batch_size: 16 },
    }),
  },
}))

const components: Component[] = [
  {
    id: "mape",
    provider_commit: "pinned",
    scope: "metric",
    type: "mape",
    source_hash: "a",
    origin: "builtin",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: { params: [] },
  },
  {
    id: "mae",
    provider_commit: "pinned",
    scope: "metric",
    type: "mae",
    source_hash: "b",
    origin: "builtin",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: { params: [] },
  },
  {
    id: "finetune",
    provider_commit: "pinned",
    scope: "task",
    type: "batterylifefinetune",
    source_hash: "c",
    origin: "builtin",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: { params: [] },
  },
  {
    id: "run",
    provider_commit: "pinned",
    scope: "task",
    type: "batteryliferun",
    source_hash: "e",
    origin: "builtin",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: { params: [] },
  },
  {
    id: "mytask",
    provider_commit: "pinned",
    scope: "task",
    type: "mytask",
    source_hash: "f",
    origin: "builtin",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: { params: [] },
  },
  {
    id: "earlystop",
    provider_commit: "pinned",
    scope: "others",
    type: "earlystop",
    source_hash: "g",
    origin: "builtin",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: { params: [] },
  },
]

function OutlineHarness({ initialText = "mate:\n  device: auto\nmetric:\n  - type: mape\n" }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  const [text, setText] = useState(initialText)
  return (
    <QueryClientProvider client={client}>
      <ConfigOutline
        text={text}
        components={components}
        devices={["cuda:0"]}
        datasetNames={["Three batteries"]}
        sections={{
          meta: <p>基本信息绑定区</p>,
          task: <p>任务绑定区</p>,
          data: <p>数据绑定区</p>,
        }}
        onChange={setText}
      />
      <output data-testid="serialized-config">{text}</output>
    </QueryClientProvider>
  )
}

const optimizerChoices: Component[] = [
  {
    id: "optimizer-adamw",
    provider_commit: "pinned",
    scope: "optimizers",
    type: "AdamW",
    source_hash: "o1",
    origin: "provider",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: { params: [] },
  },
  {
    id: "optimizer-sgd",
    provider_commit: "pinned",
    scope: "optimizers",
    type: "SGD",
    source_hash: "o2",
    origin: "provider",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: { params: [] },
  },
  {
    id: "optimizer-adambuilder",
    provider_commit: "pinned",
    scope: "optimizers",
    type: "AdamBuilder",
    source_hash: "o3",
    origin: "provider",
    state: "disabled",
    referenced_by: 1,
    resource_ref: null,
    schema: { params: [] },
  },
  {
    id: "optimizer-lion",
    provider_commit: "pinned",
    scope: "optimizers",
    type: "Lion",
    source_hash: "o4",
    origin: "provider",
    state: "deleted",
    referenced_by: 0,
    resource_ref: null,
    schema: { params: [] },
  },
]

function OptimizerHarness({ initialType }: { initialType: string }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  const [text, setText] = useState(
    `mate:\n  device: auto\noptimizers:\n  type: ${initialType}\n  name: optimizer\n  params: {}\n`,
  )
  return (
    <QueryClientProvider client={client}>
      <ConfigOutline
        text={text}
        components={optimizerChoices}
        devices={[]}
        sections={{
          meta: <p>基本信息绑定区</p>,
          task: <p>任务绑定区</p>,
          data: <p>数据绑定区</p>,
        }}
        onChange={setText}
      />
      <output data-testid="serialized-config">{text}</output>
    </QueryClientProvider>
  )
}

function DatafactoryOutlineHarness() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  const [text, setText] = useState("datafactory:\n  type: batterylifedatasetfactory\n  params: {}\n")
  const datafactory: Component = {
    id: "datafactory",
    provider_commit: "pinned",
    scope: "datafactory",
    type: "batterylifedatasetfactory",
    source_hash: "d",
    origin: "builtin",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: null,
  }
  return (
    <QueryClientProvider client={client}>
      <ConfigOutline
        text={text}
        components={[datafactory]}
        devices={[]}
        datasetNames={["Three batteries"]}
        sections={{
          meta: <p>基本信息绑定区</p>,
          task: <p>任务绑定区</p>,
          data: <p>数据绑定区</p>,
        }}
        onChange={setText}
      />
      <output data-testid="serialized-config">{text}</output>
    </QueryClientProvider>
  )
}

function LinkedOutlineHarness() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  const [text, setText] = useState(
    "mate:\n  device: auto\nmodel:\n  type: CPMLP\n  name: model\n  params:\n    charge_discharge_length: 300\n    early_cycle_threshold: 100\ndatafactory:\n  type: BatteryLifeDatasetFactory\n  params:\n    dataset: CALCE\n    charge_discharge_len: 300\n    early_cycle_threshold: 100\n",
  )
  const model: Component = {
    id: "model",
    provider_commit: "pinned",
    scope: "model",
    type: "CPMLP",
    source_hash: "m",
    origin: "builtin",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: {
      params: [
        { name: "charge_discharge_length", annotation: "int", required: true, configurable: true },
        { name: "early_cycle_threshold", annotation: "int", required: true, configurable: true },
      ],
    },
  }
  const datafactory: Component = {
    id: "datafactory",
    provider_commit: "pinned",
    scope: "datafactory",
    type: "BatteryLifeDatasetFactory",
    source_hash: "d",
    origin: "builtin",
    state: "enabled",
    referenced_by: 0,
    resource_ref: null,
    schema: {
      params: [
        { name: "dataset", annotation: "str", required: true, configurable: true },
        { name: "charge_discharge_len", annotation: "int", required: true, configurable: true },
        { name: "early_cycle_threshold", annotation: "int", required: true, configurable: true },
      ],
    },
  }
  return (
    <QueryClientProvider client={client}>
      <ConfigOutline
        text={text}
        components={[model, datafactory]}
        devices={[]}
        sections={{
          meta: <p>基本信息绑定区</p>,
          task: <p>任务绑定区</p>,
          data: <p>数据绑定区</p>,
        }}
        onChange={setText}
      />
      <output data-testid="serialized-config">{text}</output>
    </QueryClientProvider>
  )
}

describe("unified configuration outline", () => {
  it("keeps the bound dataset read-only and syncs shared model/factory parameters", () => {
    render(<LinkedOutlineHarness />)
    fireEvent.click(screen.getByRole("button", { name: "数据" }))
    expect(screen.getByLabelText(/^dataset/)).toBeDisabled()
    expect(screen.getByText("由「数据」里的数据集选择决定；改数据集请回到「数据」分类。")).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/^charge_discharge_len/), { target: { value: "200" } })
    fireEvent.click(screen.getByRole("button", { name: "模型" }))
    expect(screen.getByLabelText(/^charge_discharge_length/)).toHaveValue(200)
    fireEvent.change(screen.getByLabelText(/^early_cycle_threshold/), { target: { value: "80" } })
    fireEvent.click(screen.getByRole("button", { name: "数据" }))
    expect(screen.getByLabelText(/^early_cycle_threshold/)).toHaveValue(80)
    const serialized = screen.getByTestId("serialized-config").textContent ?? ""
    expect(serialized).toContain("charge_discharge_len: 200")
    expect(serialized).toContain("charge_discharge_length: 200")
  })

  it("shows the binding sections inside the same outline", () => {
    render(<OutlineHarness />)
    expect(screen.getByRole("button", { name: "基本信息" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "任务" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "数据" })).toBeInTheDocument()
    expect(screen.getByText("基本信息绑定区")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "任务" }))
    expect(screen.getByText("任务绑定区")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "数据" }))
    expect(screen.getByText("数据绑定区")).toBeInTheDocument()
  })

  it("adds a repeated metric entry with a concrete unique name and expands it inline", () => {
    render(<OutlineHarness />)
    fireEvent.click(screen.getByRole("button", { name: /评估指标/ }))
    fireEvent.click(screen.getByRole("button", { name: "添加条目" }))

    expect(screen.getByRole("heading", { name: "评估指标 2" })).toBeInTheDocument()
    const config = parse(screen.getByTestId("serialized-config").textContent ?? "") as {
      metric: { type: string; name?: string }[]
    }
    expect(config.metric.map((item) => item.type)).toEqual(["mape", "mae"])
    expect(config.metric[1]?.name).toBe("mae")
  })

  it("shows backend defaults without writing them while browsing", async () => {
    render(<DatafactoryOutlineHarness />)
    fireEvent.click(screen.getByRole("button", { name: "数据" }))

    expect(await screen.findByRole("spinbutton", { name: "eval_cycle_max · 必填" })).toBeInTheDocument()
    const batchSize = screen.getByRole("spinbutton", { name: "batch_size" }) as HTMLInputElement
    expect(batchSize.value).toBe("")
    expect(batchSize.placeholder).toBe("16")
    const config = parse(screen.getByTestId("serialized-config").textContent ?? "") as {
      datafactory: { params: Record<string, unknown> }
    }
    expect(config.datafactory.params).not.toHaveProperty("batch_size")
    expect(config.datafactory.params).not.toHaveProperty("split_file")
    expect(screen.queryByRole("textbox", { name: "split_file" })).not.toBeInTheDocument()
  })

  it("collapses and re-expands an inline entry editor", async () => {
    render(<OutlineHarness />)
    fireEvent.click(screen.getByRole("button", { name: /评估指标/ }))
    fireEvent.click(screen.getByRole("button", { name: "添加条目" }))
    expect(screen.getByRole("heading", { name: "评估指标 2" })).toBeInTheDocument()

    // Entry rows are the only buttons with aria-expanded on this pane.
    const rows = screen.getAllByRole("button", { expanded: false })
    fireEvent.click(rows[rows.length - 1])
    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: "评估指标 2" })).not.toBeInTheDocument()
    })
    const reopened = screen.getAllByRole("button", { expanded: false })
    fireEvent.click(reopened[reopened.length - 1])
    expect(screen.getByRole("heading", { name: "评估指标 2" })).toBeInTheDocument()
  })

  it("keeps unknown components visible when the catalog and schema are offline", async () => {
    vi.mocked(api.componentSchema).mockRejectedValueOnce(new Error("offline"))
    render(
      <OutlineHarness
        initialText={
          "mate:\n  device: auto\ncustom:\n  type: ghost\n  params:\n    x: 1\n    ref: '@model'\n"
        }
      />,
    )
    fireEvent.click(screen.getByRole("button", { name: "custom" }))

    expect(await screen.findByText(/无法读取组件参数/)).toBeInTheDocument()
    expect(screen.getByRole("spinbutton", { name: "x" })).toHaveValue(1)
    expect(screen.getByTestId("serialized-config").textContent).toContain("custom:")
    expect(screen.getByTestId("serialized-config").textContent).toContain("ref: '@model'")
  })

  it("does not inject defaults when switching sections", async () => {
    render(<DatafactoryOutlineHarness />)
    fireEvent.click(screen.getByRole("button", { name: "数据" }))
    await screen.findByRole("spinbutton", { name: "eval_cycle_max · 必填" })
    fireEvent.click(screen.getByRole("button", { name: "运行设置" }))

    await waitFor(() => {
      const config = parse(screen.getByTestId("serialized-config").textContent ?? "") as {
        datafactory: { params: Record<string, unknown> }
      }
      expect(config.datafactory.params).toEqual({})
    })
  })

  it("offers only enabled components and marks a disabled current type", async () => {
    render(<OptimizerHarness initialType="AdamBuilder" />)
    fireEvent.click(screen.getByRole("button", { name: "优化器" }))

    const select = await screen.findByRole("combobox", { name: "组件类型" })
    expect(select).toHaveValue("AdamBuilder")
    const options = within(select)
      .getAllByRole("option")
      .map((option) => option.textContent)
    expect(options).toContain("AdamBuilder（已禁用，参数原样保留）")
    expect(options).toContain("AdamW")
    expect(options).toContain("SGD")
    expect(options).not.toContain("Lion")
  })

  it("marks a deleted current type without replacing it", async () => {
    render(<OptimizerHarness initialType="Lion" />)
    fireEvent.click(screen.getByRole("button", { name: "优化器" }))

    const select = await screen.findByRole("combobox", { name: "组件类型" })
    expect(select).toHaveValue("Lion")
    expect(within(select).getByRole("option", { name: "Lion（已删除，参数原样保留）" })).toBeInTheDocument()
    expect(screen.getByTestId("serialized-config")).toHaveTextContent("type: Lion")
  })
})
