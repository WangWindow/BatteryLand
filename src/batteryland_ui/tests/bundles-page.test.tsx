import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { BundleDetail, BundleManifest, BundleSummary } from "../src/features/bundles/api"
import { bundlesApi } from "../src/features/bundles/api"
import BundlesPage from "../src/pages/bundles"

vi.mock("../src/features/bundles/api", () => ({
  bundlesApi: { list: vi.fn(), detail: vi.fn() },
}))

const manifest: BundleManifest = {
  schema: 1,
  id: "batteryland.hello",
  name: "示例捆绑包",
  version: "1.0.0",
  description: "阶段 0 的完整清单样例。",
  author: "BatteryLand",
  license: "MIT",
  host: { api: ">=1.0 <2.0", python: ">=3.14", ui: "declarative-1" },
  kind: "capability",
  requires: [],
  permissions: {
    data_roots: ["read"],
    network: [],
    gpu: false,
    subprocess: false,
    storage_mb: 16,
    ui_slots: ["analysis.page"],
  },
  backend: {
    runtime: "bundle-env",
    entry: "backend/entry.py:register",
    routes: [],
    jobs: [],
    analysis_kinds: [],
  },
  ui: { mode: "declarative", pages: [], nav: [], slots: [], assets: [] },
  activation: "hot",
  checksums: "checksums.json",
}

const verified: BundleSummary = {
  id: "batteryland.hello",
  name: "示例捆绑包",
  version: "1.0.0",
  kind: "capability",
  origin: "on_disk",
  status: "unregistered",
  verification: { ok: true, findings: [] },
}

const failing: BundleSummary = {
  id: "batteryland.broken",
  name: "损坏捆绑包",
  version: "0.1.0",
  kind: "capability",
  origin: "registered",
  status: "disabled",
  verification: {
    ok: false,
    findings: [
      { severity: "error", message: "引用的文件不存在：backend/entry.py（入口文件）" },
      { severity: "warning", message: "未提供校验清单，只校验清单结构与引用文件。" },
    ],
  },
}

function detail(summary: BundleSummary): BundleDetail {
  return {
    ...summary,
    manifest: summary.id === "batteryland.hello" ? manifest : null,
    versions: [summary.version],
  }
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <BundlesPage />
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.mocked(bundlesApi.list).mockResolvedValue({
    items: [verified, failing],
    total: 2,
    page: 1,
    page_size: 50,
  })
  vi.mocked(bundlesApi.detail).mockImplementation(async (id) =>
    detail(id === "batteryland.hello" ? verified : failing),
  )
})

describe("bundles page", () => {
  it("lists name, id, version, kind, origin, status and verification", async () => {
    renderPage()

    expect(await screen.findByText("示例捆绑包")).toBeInTheDocument()
    expect(screen.getByText("batteryland.hello")).toBeInTheDocument()
    expect(screen.getAllByText("1.0.0").length).toBeGreaterThan(0)
    expect(screen.getByText("损坏捆绑包")).toBeInTheDocument()
    expect(screen.getAllByText("能力").length).toBe(2)
    expect(screen.getByText("磁盘")).toBeInTheDocument()
    expect(screen.getByText("已登记")).toBeInTheDocument()
    expect(screen.getByText("未登记")).toBeInTheDocument()
    expect(screen.getByText("已停用")).toBeInTheDocument()
    expect(screen.getAllByText("通过").length).toBeGreaterThan(0)
    expect(screen.getByText("未通过")).toBeInTheDocument()
    expect(screen.getByText("2 项")).toBeInTheDocument()
  })

  it("opens a bundle's manifest, permissions and findings", async () => {
    renderPage()
    await screen.findByText("示例捆绑包")

    expect(await screen.findByText("只读")).toBeInTheDocument()
    expect(screen.getByText("不联网")).toBeInTheDocument()
    expect(screen.getByText("16 MiB")).toBeInTheDocument()
    expect(screen.getByText("清单校验通过")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: /清单 JSON/ }))
    expect(await screen.findByText(/"entry": "backend\/entry.py:register"/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: /损坏捆绑包/ }))
    expect(await screen.findByText(/引用的文件不存在：backend\/entry.py（入口文件）/)).toBeInTheDocument()
    expect(screen.getByText(/未提供校验清单，只校验清单结构与引用文件/)).toBeInTheDocument()
    expect(screen.getByText("清单不可用，无法汇总权限和兼容信息。")).toBeInTheDocument()
  })

  it("shows the empty state and the search miss", async () => {
    vi.mocked(bundlesApi.list).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 50,
    })
    renderPage()

    expect(await screen.findByText("暂无捆绑包")).toBeInTheDocument()
    expect(
      screen.getByText("捆绑包为宿主增加可拆卸的能力，宿主从数据目录的 bundles/ 子目录和登记表读取它们。"),
    ).toBeInTheDocument()
    fireEvent.change(screen.getByRole("textbox", { name: "搜索捆绑包" }), {
      target: { value: "missing" },
    })
    await waitFor(() =>
      expect(bundlesApi.list).toHaveBeenLastCalledWith(
        { q: "missing", page: 1, page_size: 50 },
        expect.anything(),
      ),
    )
    expect(await screen.findByText("没有匹配的捆绑包")).toBeInTheDocument()
  })
})
