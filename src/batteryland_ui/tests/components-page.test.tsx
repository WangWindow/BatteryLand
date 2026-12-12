import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { Component } from "../src/api/types"
import ComponentsPage from "../src/pages/components"
import { renderWithProviders } from "./render"

vi.mock("../src/api/client", () => ({
  api: {
    components: vi.fn(),
    componentSchema: vi.fn(),
    componentSource: vi.fn(),
    setComponentState: vi.fn(),
    deleteComponent: vi.fn(),
    restoreComponent: vi.fn(),
    updateComponent: vi.fn(),
    uploadComponent: vi.fn(),
  },
}))

type ComponentPatch = Partial<Component> & Pick<Component, "id" | "scope" | "type">

function component(patch: ComponentPatch): Component {
  return {
    provider_commit: "pinned",
    source_hash: "source-hash",
    origin: "provider",
    state: "enabled",
    referenced_by: 0,
    resource_ref: "uploaded_components:model.py",
    schema: { params: [] },
    ...patch,
  }
}

const cpmlp = component({
  id: "model-cpmlp",
  scope: "model",
  type: "CPMLP",
  referenced_by: 1,
})
const higherModel = component({
  id: "model-higher",
  scope: "model",
  type: "HigherModel",
  origin: "uploaded",
  state: "disabled",
  referenced_by: 2,
})
const uploadedHook = component({
  id: "hook-uploaded",
  scope: "hook",
  type: "MyHook",
  origin: "uploaded",
  source_hash: "old-hash",
})

let catalog: Component[]

function renderPage(entry = "/components") {
  return renderWithProviders(<ComponentsPage />, { entry })
}

async function openComponent(type: string, tab?: string) {
  await screen.findByText("CPMLP")
  if (tab) fireEvent.mouseDown(screen.getByRole("tab", { name: new RegExp(tab) }))
  const card = await screen.findByRole("button", { name: new RegExp(type) })
  fireEvent.click(card)
  return screen.findByRole("dialog")
}

describe("components page", () => {
  beforeEach(() => {
    catalog = [
      cpmlp,
      higherModel,
      uploadedHook,
      component({ id: "metric-mape", scope: "metric", type: "mape" }),
      component({
        id: "model-old",
        scope: "model",
        type: "OldModel",
        state: "deleted",
        referenced_by: 3,
      }),
    ]
    vi.mocked(api.components).mockImplementation(async () => catalog)
    vi.mocked(api.componentSchema).mockResolvedValue({ params: [] })
    vi.mocked(api.componentSource).mockResolvedValue({
      scope: "model",
      type: "CPMLP",
      origin: "provider",
      state: "enabled",
      file_name: "cpmlp.py",
      source: "class CPMLP:\n    pass\n",
      source_hash: "source-hash",
    })
    vi.mocked(api.setComponentState).mockImplementation(async (scope, type, state) => {
      const updated = catalog.find((item) => item.scope === scope && item.type === type)
      if (!updated) throw new Error("missing component")
      return { ...updated, state }
    })
    vi.mocked(api.deleteComponent).mockImplementation(async (scope, type) => {
      const target = catalog.find((item) => item.scope === scope && item.type === type)
      if (!target) throw new Error("missing component")
      return { ...target, state: "deleted", referenced_by: target.referenced_by }
    })
    vi.mocked(api.restoreComponent).mockImplementation(async (scope, type) => {
      const target = catalog.find((item) => item.scope === scope && item.type === type)
      if (!target) throw new Error("missing component")
      return { ...target, state: "enabled" }
    })
    vi.mocked(api.updateComponent).mockImplementation(async (scope, type) => {
      const target = catalog.find((item) => item.scope === scope && item.type === type)
      if (!target) throw new Error("missing component")
      return { ...target, source_hash: "new-hash" }
    })
  })

  it("shows origin, state and draft references and hides deleted components by default", async () => {
    renderPage()

    expect(await screen.findByText("CPMLP")).toBeInTheDocument()
    expect(screen.getByText("HigherModel")).toBeInTheDocument()
    expect(screen.getAllByText("DeepPlatform").length).toBeGreaterThan(0)
    expect(screen.getAllByText("已上传").length).toBeGreaterThan(0)
    expect(screen.getByText("已禁用")).toBeInTheDocument()
    expect(screen.getByText("被 2 个实验引用")).toBeInTheDocument()
    expect(screen.queryByText("OldModel")).not.toBeInTheDocument()

    fireEvent.mouseDown(screen.getByRole("tab", { name: /钩子/ }))
    expect(screen.getByText("已上传")).toBeInTheDocument()

    fireEvent.mouseDown(screen.getByRole("tab", { name: /模型/ }))
    fireEvent.click(screen.getByRole("checkbox", { name: "显示已删除" }))

    expect(await screen.findByText("OldModel")).toBeInTheDocument()
    expect(screen.getByText("已删除")).toBeInTheDocument()
    expect(screen.getByText("被 3 个实验引用")).toBeInTheDocument()
  })

  it("searches component names across categories", async () => {
    renderPage()
    await screen.findByText("CPMLP")

    fireEvent.change(screen.getByRole("textbox", { name: "搜索组件" }), { target: { value: "higher" } })

    expect(await screen.findByText("HigherModel")).toBeInTheDocument()
    expect(screen.queryByText("CPMLP")).not.toBeInTheDocument()
    expect(screen.queryByText("MyHook")).not.toBeInTheDocument()

    fireEvent.change(screen.getByRole("textbox", { name: "搜索组件" }), { target: { value: "missing" } })

    expect(await screen.findByText("没有匹配的组件")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "清除搜索" }))
    expect(await screen.findByText("CPMLP")).toBeInTheDocument()
  })

  it("shows the true-empty state with an upload action", async () => {
    catalog = []
    renderPage()

    expect(await screen.findByText("还没有组件")).toBeInTheDocument()
    expect(screen.getByText("上传 Python 组件后，实验配置即可选择它。")).toBeInTheDocument()
    const uploadButtons = screen.getAllByRole("button", { name: "上传组件" })
    expect(uploadButtons).toHaveLength(2)
    fireEvent.click(uploadButtons[uploadButtons.length - 1])
    expect(await screen.findByRole("dialog", { name: "上传组件" })).toBeInTheDocument()
  })

  it("opens a component directly from ?open", async () => {
    renderPage("/components?open=model-cpmlp")

    expect(await screen.findByRole("dialog", { name: "CPMLP" })).toBeInTheDocument()
  })

  it("copies the component name and confirms on the button", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    })
    renderPage()
    const dialog = await openComponent("CPMLP")

    fireEvent.click(within(dialog).getByRole("button", { name: "复制组件名" }))

    expect(await within(dialog).findByRole("button", { name: "已复制组件名" })).toBeInTheDocument()
    expect(writeText).toHaveBeenCalledWith("CPMLP")
  })

  it("disables and re-enables a component from its detail panel", async () => {
    renderPage()
    const dialog = await openComponent("CPMLP")

    fireEvent.click(within(dialog).getByRole("button", { name: "禁用" }))

    await waitFor(() => expect(api.setComponentState).toHaveBeenCalledWith("model", "CPMLP", "disabled"))
    expect(await within(dialog).findByRole("button", { name: "启用" })).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole("button", { name: "启用" }))

    await waitFor(() => expect(api.setComponentState).toHaveBeenLastCalledWith("model", "CPMLP", "enabled"))
    expect(await within(dialog).findByRole("button", { name: "禁用" })).toBeInTheDocument()
  })

  it("confirms why an uploaded component cannot be restored and closes after deletion", async () => {
    renderPage()
    const dialog = await openComponent("MyHook", "钩子")

    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }))

    expect(await within(dialog).findByText(/无法恢复/)).toBeInTheDocument()
    expect(within(dialog).getByText(/重新上传源码/)).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole("button", { name: "删除组件" }))

    await waitFor(() => expect(api.deleteComponent).toHaveBeenCalledWith("hook", "MyHook"))
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
  })

  it("lists draft references before deleting a built-in and can restore it afterwards", async () => {
    renderPage()
    const dialog = await openComponent("CPMLP")

    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }))

    expect(await within(dialog).findByText(/可在“显示已删除”中恢复/)).toBeInTheDocument()
    expect(within(dialog).getByText(/有 1 个已保存的实验草稿引用它/)).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole("button", { name: "删除组件" }))
    await waitFor(() => expect(api.deleteComponent).toHaveBeenCalledWith("model", "CPMLP"))
    expect(await within(dialog).findByText("已删除")).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole("button", { name: "恢复" }))

    await waitFor(() => expect(api.restoreComponent).toHaveBeenCalledWith("model", "CPMLP"))
    expect(await within(dialog).findByRole("button", { name: "禁用" })).toBeInTheDocument()
  })

  it("shows component source with the file name and a download action", async () => {
    renderPage()
    const dialog = await openComponent("CPMLP")

    fireEvent.click(within(dialog).getByRole("button", { name: "查看源码" }))

    expect(await within(dialog).findByText(/cpmlp\.py · source-hash/)).toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: "下载源码" })).toBeEnabled()
    expect(within(dialog).getByRole("button", { name: "返回组件详情" })).toBeInTheDocument()
    expect(api.componentSource).toHaveBeenCalledWith("model", "CPMLP", expect.anything())
  })

  it("updates an uploaded component and shows the new hash", async () => {
    renderPage()
    const dialog = await openComponent("MyHook", "钩子")

    fireEvent.click(within(dialog).getByRole("button", { name: "更新源码" }))
    const file = new File(["class MyHook:\n    pass\n"], "my_hook.py", { type: "text/x-python" })
    fireEvent.change(within(dialog).getByLabelText("新的 Python 文件"), {
      target: { files: [file] },
    })
    fireEvent.click(within(dialog).getByRole("button", { name: "更新源码" }))

    await waitFor(() => expect(api.updateComponent).toHaveBeenCalledWith("hook", "MyHook", file))
    expect(await within(dialog).findByText(/新的哈希/)).toBeInTheDocument()
    expect(within(dialog).getAllByText("new-hash").length).toBeGreaterThan(0)
  })
})
