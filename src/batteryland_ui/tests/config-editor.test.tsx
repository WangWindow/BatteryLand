import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ChangeEvent, KeyboardEvent, ReactNode } from "react"
import { useState } from "react"
import { describe, expect, it, vi } from "vitest"
import { parse } from "yaml"
import { api } from "../src/api/client"
import type { Component } from "../src/api/types"
import { ConfigEditor } from "../src/components/config-editor"

vi.mock("../src/api/client", () => ({
  api: {
    componentSchema: vi.fn().mockResolvedValue({
      scope: "datafactory",
      type: "batterylandbatterylifedatasetfactory",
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

vi.mock("@primer/react", async () => {
  const React = await import("react")
  type Props = {
    children?: ReactNode
    onClick?: () => void
    onChange?: (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => void
    checked?: boolean
    value?: string
    type?: string
    id?: string
    disabled?: boolean
    placeholder?: string
    "aria-label"?: string
    onBlur?: () => void
    onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void
  }
  const Button = ({ children, onClick, ...props }: Props) =>
    React.createElement("button", { ...withoutVisualProps(props), onClick, type: "button" }, children)
  const Checkbox = ({ checked, onChange, ...props }: Props) =>
    React.createElement("input", { ...props, type: "checkbox", checked, onChange })
  const TextInput = ({ onChange, ...props }: Props) => React.createElement("input", { ...props, onChange })
  const Select = Object.assign(
    ({ children, onChange, value, ...props }: Props) =>
      React.createElement("select", { ...props, onChange, value }, children),
    {
      Option: ({ children, value }: Props) => React.createElement("option", { value }, children),
    },
  )
  const FormControl = Object.assign(
    ({ children }: { children?: ReactNode }) => React.createElement("div", null, children),
    {
      Label: ({ children }: { children?: ReactNode }) => React.createElement("label", null, children),
    },
  )
  return { Button, Checkbox, FormControl, Select, TextInput, useTheme: () => ({ colorMode: "day" }) }
})

function withoutVisualProps(props: object) {
  const rest: Record<string, unknown> = { ...props }
  for (const key of ["leadingVisual", "variant", "size", "loading"]) delete rest[key]
  return rest
}

const components: Component[] = [
  {
    id: "mape",
    provider_commit: "pinned",
    scope: "metric",
    type: "mape",
    source_hash: "a",
    origin: "builtin",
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
    resource_ref: null,
    schema: { params: [] },
  },
]

function EditorHarness({ initialText = "mate:\n  device: auto\nmetric:\n  - type: mape\n" }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  const [text, setText] = useState(initialText)
  return (
    <QueryClientProvider client={client}>
      <ConfigEditor text={text} components={components} devices={["cuda:0"]} onChange={setText} />
      <output data-testid="serialized-config">{text}</output>
    </QueryClientProvider>
  )
}

function DatafactoryEditorHarness() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  const [text, setText] = useState(
    "datafactory:\n  type: batterylandbatterylifedatasetfactory\n  params: {}\n",
  )
  const datafactory: Component = {
    id: "datafactory",
    provider_commit: "pinned",
    scope: "datafactory",
    type: "batterylandbatterylifedatasetfactory",
    source_hash: "d",
    origin: "builtin",
    resource_ref: null,
    schema: null,
  }
  return (
    <QueryClientProvider client={client}>
      <ConfigEditor text={text} components={[datafactory]} devices={[]} onChange={setText} />
      <output data-testid="serialized-config">{text}</output>
    </QueryClientProvider>
  )
}

describe("visual training config editor", () => {
  it("adds a repeated metric entry with a concrete unique name", () => {
    render(<EditorHarness />)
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
    render(<DatafactoryEditorHarness />)
    fireEvent.click(screen.getByRole("button", { name: "数据处理" }))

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

  it("marks fine-tune as editable but not runnable", () => {
    render(<EditorHarness initialText={"mate:\n  device: auto\ntask:\n  type: batterylifefinetune\n"} />)
    fireEvent.click(screen.getByRole("button", { name: /任务/ }))

    expect(screen.getByText("需权重")).toBeInTheDocument()
    expect(screen.getByText(/保存草稿不受影响/)).toBeInTheDocument()
  })

  it("does not mark a registered MyTask as unavailable before validation", () => {
    render(<EditorHarness initialText={"mate:\n  device: auto\ntask:\n  type: mytask\n"} />)
    fireEvent.click(screen.getByRole("button", { name: /任务/ }))

    expect(screen.getByText("已注册")).toBeInTheDocument()
    expect(screen.queryByText(/未声明该任务能力/)).not.toBeInTheDocument()
    expect(screen.queryByText(/保存草稿不受影响/)).not.toBeInTheDocument()
  })

  it("preserves task params when the task type changes", () => {
    render(
      <EditorHarness
        initialText={"mate:\n  device: auto\ntask:\n  type: batterylifefinetune\n  params:\n    seed: 7\n"}
      />,
    )
    fireEvent.click(screen.getByRole("button", { name: /任务/ }))
    fireEvent.change(screen.getByRole("combobox", { name: "任务类型" }), {
      target: { value: "batteryliferun" },
    })

    const config = parse(screen.getByTestId("serialized-config").textContent ?? "") as {
      task: { type: string; params?: { seed?: number } }
    }
    expect(config.task.type).toBe("batteryliferun")
    expect(config.task.params?.seed).toBe(7)
  })

  it("keeps unknown components visible when the catalog and schema are offline", async () => {
    vi.mocked(api.componentSchema).mockRejectedValueOnce(new Error("offline"))
    render(
      <EditorHarness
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
    render(<DatafactoryEditorHarness />)
    fireEvent.click(screen.getByRole("button", { name: "数据处理" }))
    await screen.findByRole("spinbutton", { name: "eval_cycle_max · 必填" })
    fireEvent.click(screen.getByRole("button", { name: "运行设置" }))

    await waitFor(() => {
      const config = parse(screen.getByTestId("serialized-config").textContent ?? "") as {
        datafactory: { params: Record<string, unknown> }
      }
      expect(config.datafactory.params).toEqual({})
    })
  })
})
