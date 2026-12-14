import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { DataSource, Schema, Split } from "../src/api/types"
import { SelectionProvider } from "../src/app/context"
import DataPage from "../src/pages/data"
import { renderWithProviders } from "./render"

vi.mock("../src/api/client", () => ({
  api: {
    sources: vi.fn(),
    splits: vi.fn(),
    datasetRoots: vi.fn(),
    catalogStatus: vi.fn(),
  },
}))

const now = "2026-10-25T10:00:00Z"

const calceSource: DataSource = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "CALCE",
  root_alias: "lab",
  group_prefix: "CALCE",
  revision: 1,
  battery_count: 2,
  available_battery_count: 2,
  dataset_count: 0,
  availability: "available",
  created_at: now,
}

const lcoSource: DataSource = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "LCO",
  root_alias: "battery_life",
  group_prefix: "LCO",
  revision: 1,
  battery_count: 1,
  available_battery_count: 1,
  dataset_count: 0,
  availability: "available",
  created_at: now,
}

const roots: Schema["DatasetRootInfo"][] = [
  {
    root_alias: "battery_life",
    path: "/srv/battery_life",
    availability: "available",
    descriptor: { present: false, datasets: [], issues: [] },
  },
  {
    root_alias: "lab",
    path: "/srv/lab-data",
    availability: "available",
    descriptor: {
      present: true,
      schema_version: 1,
      name: "实验室数据",
      description: "实验室处理后的电池数据。",
      owner: "数据管理员",
      version: "2024-06",
      datasets: [{ name: "CALCE", description: "CALCE 主数据集。", category: "benchmark" }],
      issues: [],
    },
  },
  {
    root_alias: "broken",
    path: "/srv/broken",
    availability: "missing",
    descriptor: {
      present: true,
      schema_version: 1,
      name: "待修复的数据",
      description: "标签目录尚未创建。",
      owner: "数据管理员",
      version: "2024-07",
      datasets: [],
      issues: [
        {
          code: "missing_directory",
          message: "labels directory does not exist",
          path: "metadata/Life labels",
        },
      ],
    },
  },
]

const calceSplit: Split = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "CALCE",
  sources: [{ source_id: calceSource.id, root_alias: "lab", source_revision: 1 }],
  origin: "builtin",
  source_ref: "datasets/batteryLife/data_split/CALCE.json",
  read_only: true,
  execution_ready: true,
  resolution: { matched: 2, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
  revision: 1,
  head_version: 1,
  version: 1,
  counts: { train: 1, val: 1, test: 0 },
  payload: null,
  statistics: null,
  created_at: now,
}

function renderPage() {
  return renderWithProviders(
    <SelectionProvider>
      <DataPage />
    </SelectionProvider>,
    { entry: "/data" },
  )
}

describe("data page file browser", () => {
  beforeEach(() => {
    sessionStorage.removeItem("batteryland.selection.v1")
    vi.mocked(api.sources).mockResolvedValue({
      items: [calceSource, lcoSource],
      total: 2,
      page: 1,
      page_size: 200,
    })
    vi.mocked(api.splits).mockImplementation(async (params) => ({
      items: [calceSplit],
      total: 1,
      page: params?.page ?? 1,
      page_size: params?.page_size ?? 50,
    }))
    vi.mocked(api.datasetRoots).mockResolvedValue(roots)
    vi.mocked(api.catalogStatus).mockResolvedValue({
      state: "ready",
      generation: 1,
      file_count: 3,
      source_count: 2,
      started_at: now,
      completed_at: now,
      error: null,
    })
  })

  it("opens directly on the folders without loading split summaries", async () => {
    renderPage()

    expect(await screen.findByRole("button", { name: "打开 CALCE" })).toBeInTheDocument()
    expect(screen.queryByRole("region", { name: "开始使用" })).not.toBeInTheDocument()
    expect(screen.queryByRole("region", { name: "数据规模" })).not.toBeInTheDocument()
    expect(screen.queryByRole("heading", { name: "数据根目录" })).not.toBeInTheDocument()
    expect(screen.getByRole("link", { name: "新建数据集" })).toHaveAttribute(
      "href",
      "/data?view=datasets&create=1",
    )
    expect(api.splits).not.toHaveBeenCalled()
  })

  it("shows the configuration guide when no usable dataset root exists", async () => {
    vi.mocked(api.sources).mockResolvedValue({ items: [], total: 0, page: 1, page_size: 200 })
    vi.mocked(api.datasetRoots).mockResolvedValue([{ ...roots[2], availability: "missing" }])
    renderPage()

    expect(await screen.findByText("数据目录暂不可用")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "查看配置说明" })).toHaveAttribute("href", "/guide/data")
  })

  it("keeps a whole-folder selection when filtering the folder grid", async () => {
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole("checkbox", { name: "选择整个 CALCE" }))
    const search = screen.getByRole("textbox", { name: "搜索电池文件夹" })
    await user.type(search, "lco")
    expect(screen.queryByRole("button", { name: "打开 CALCE" })).not.toBeInTheDocument()
    expect(screen.getByText("2 个电池 · 1 个数据源")).toBeInTheDocument()
    await user.click(screen.getByRole("checkbox", { name: "选择整个 LCO" }))
    await user.clear(search)
    expect(screen.getByRole("checkbox", { name: "选择整个 CALCE" })).toBeChecked()
    expect(screen.getByText("3 个电池 · 2 个数据源")).toBeInTheDocument()
  })

  it("distinguishes duplicate folder names without showing absolute paths", async () => {
    vi.mocked(api.sources).mockResolvedValue({
      items: [calceSource, { ...lcoSource, name: "CALCE" }],
      total: 2,
      page: 1,
      page_size: 200,
    })
    renderPage()
    expect(await screen.findByTitle("CALCE · lab：CALCE 主数据集。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "打开 CALCE · battery_life" })).toBeInTheDocument()
    expect(screen.queryByText(/\/srv\//)).not.toBeInTheDocument()
  })

  it("shows the descriptor description under a dataset in the dataset table", async () => {
    renderPage()
    const user = userEvent.setup()

    await user.click(screen.getByRole("button", { name: "数据集划分" }))

    expect(await screen.findByRole("button", { name: "CALCE" })).toBeInTheDocument()
    expect(screen.getByText("CALCE 主数据集。")).toBeInTheDocument()
  })

  it("carries the selected batteries to the split workspace", async () => {
    renderPage()
    const user = userEvent.setup()

    await user.click(await screen.findByRole("checkbox", { name: "选择整个 CALCE" }))

    await user.click(screen.getByRole("button", { name: "数据集划分" }))

    expect(await screen.findByRole("heading", { name: "数据集划分" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "导入 JSON" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "合并数据集" })).toBeInTheDocument()
    expect(screen.getByText("已选择 2 个电池。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "用这些电池创建数据集" })).toBeInTheDocument()
  })

  it("offers 新建实验 on every dataset row and names the reason when unready", async () => {
    const unready: Split = {
      ...calceSplit,
      id: "44444444-4444-4444-8444-444444444444",
      name: "待补齐分组数据",
      execution_ready: false,
    }
    vi.mocked(api.splits).mockResolvedValue({
      items: [calceSplit, unready],
      total: 2,
      page: 1,
      page_size: 30,
    })
    renderPage()
    const user = userEvent.setup()

    await user.click(screen.getByRole("button", { name: "数据集划分" }))
    const readyRow = await screen.findByRole("row", { name: /CALCE/ })
    expect(within(readyRow).getByRole("link", { name: "新建实验" })).toHaveAttribute(
      "href",
      `/experiments/new?split=${calceSplit.id}`,
    )

    const unreadyRow = screen.getByRole("row", { name: /待补齐分组数据/ })
    const unreadyAction = within(unreadyRow).getByRole("button", { name: "新建实验" })
    expect(unreadyAction).toBeDisabled()
    expect(unreadyAction).toHaveAttribute("title", "数据集未就绪，不能用于训练。")
  })

  it("keeps the datasets visible when the roots request fails and retries it", async () => {
    vi.mocked(api.datasetRoots).mockRejectedValueOnce(new Error("网络不可用"))
    renderPage()
    const user = userEvent.setup()

    expect(await screen.findByText("数据根目录加载失败：网络不可用")).toBeInTheDocument()
    expect(screen.getByText("CALCE")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "重试" }))

    expect(await screen.findByTitle("CALCE：CALCE 主数据集。")).toBeInTheDocument()
    expect(screen.queryByText("数据根目录加载失败：网络不可用")).not.toBeInTheDocument()
  })

  it("polls dataset roots every five minutes instead of every thirty seconds", async () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval")
    renderPage()

    expect(await screen.findByTitle("CALCE：CALCE 主数据集。")).toBeInTheDocument()
    const delays = setIntervalSpy.mock.calls.map(([, delay]) => delay)
    expect(delays).toContain(300_000)
    expect(delays).not.toContain(30_000)
  })

  it("refreshes dataset roots when the window regains focus", async () => {
    renderPage()

    expect(await screen.findByTitle("CALCE：CALCE 主数据集。")).toBeInTheDocument()
    expect(api.datasetRoots).toHaveBeenCalledTimes(1)

    act(() => {
      window.dispatchEvent(new Event("visibilitychange"))
    })

    await waitFor(() => expect(api.datasetRoots).toHaveBeenCalledTimes(2))
  })
})
