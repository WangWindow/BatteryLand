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

describe("data page dataset roots", () => {
  beforeEach(() => {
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

  it("shows the first-run journey while no dataset exists and keeps 新建数据集 in the header", async () => {
    vi.mocked(api.splits).mockResolvedValue({ items: [], total: 0, page: 1, page_size: 1 })
    renderPage()

    expect(await screen.findByRole("region", { name: "开始使用" })).toBeInTheDocument()
    expect(screen.getByText("数据目录已配置")).toBeInTheDocument()
    expect(screen.getByText("选择电池并创建数据集")).toBeInTheDocument()
    expect(screen.getByText("选择电池并设置训练、验证和测试分组。")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "选择电池" })).toHaveAttribute("href", "#battery-catalog")
    const createLinks = screen.getAllByRole("link", { name: "新建数据集" })
    expect(createLinks[0]).toHaveAttribute("href", "/data?view=datasets&create=1")
    expect(createLinks).toHaveLength(2)
  })

  it("shows the configuration guide when no usable dataset root exists", async () => {
    vi.mocked(api.splits).mockResolvedValue({ items: [], total: 0, page: 1, page_size: 1 })
    vi.mocked(api.datasetRoots).mockResolvedValue([{ ...roots[2], availability: "missing" }])
    renderPage()

    expect(await screen.findByText("数据目录暂不可用")).toBeInTheDocument()
    expect(screen.getByText(/数据目录由服务器管理员配置；配置完成后平台会自动扫描。/)).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "查看配置说明" })).toHaveAttribute("href", "/guide/start")
  })

  it("hides the first-run journey once a dataset has been saved", async () => {
    vi.mocked(api.splits).mockResolvedValue({
      items: [{ ...calceSplit, origin: "created" }],
      total: 1,
      page: 1,
      page_size: 200,
    })
    renderPage()

    expect(await screen.findByText("实验室数据")).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole("region", { name: "开始使用" })).not.toBeInTheDocument())
  })

  it("shows every root and attaches descriptor text to its dataset", async () => {
    renderPage()

    expect(await screen.findByText("实验室数据")).toBeInTheDocument()
    expect(screen.getByText("battery_life")).toBeInTheDocument()
    expect(screen.getByText("/srv/battery_life")).toBeInTheDocument()
    expect(screen.getByText("/srv/lab-data")).toBeInTheDocument()
    expect(screen.getAllByText("可用")).toHaveLength(2)
    expect(screen.getByText("不可用")).toBeInTheDocument()
    expect(
      screen.getByText("实验室处理后的电池数据。 · 负责人：数据管理员 · 版本：2024-06"),
    ).toBeInTheDocument()
    expect(screen.getByText(/描述文件是可选的/)).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "查看说明" })).toHaveAttribute("href", "/guide/data")

    expect(await screen.findByText("CALCE 主数据集。")).toBeInTheDocument()

    expect(screen.getByText("batteryland.datasets.json 需要修正")).toBeInTheDocument()
    expect(screen.getByText("labels directory does not exist")).toBeInTheDocument()
    expect(screen.getByText("metadata/Life labels")).toBeInTheDocument()
  })

  it("shows the descriptor description under a dataset in the dataset table", async () => {
    renderPage()
    const user = userEvent.setup()

    await user.click(screen.getByRole("button", { name: "数据集划分" }))

    await waitFor(() => expect(screen.getByRole("heading", { name: "数据根目录" })).toBeInTheDocument())
    expect(await screen.findByRole("button", { name: "CALCE" })).toBeInTheDocument()
    expect(screen.getByText("CALCE 主数据集。")).toBeInTheDocument()
  })

  it("shares the statistics, roots panel and catalog status between both tabs", async () => {
    renderPage()
    const user = userEvent.setup()

    expect(await screen.findByRole("heading", { name: "电池" })).toBeInTheDocument()
    expect(screen.getByText("数据来源", { exact: true })).toBeInTheDocument()
    expect(screen.getByText("可用电池", { exact: true })).toBeInTheDocument()
    expect(
      within(screen.getByRole("region", { name: "数据规模" })).getByText("数据集划分", { exact: true }),
    ).toBeInTheDocument()
    expect(await screen.findByRole("checkbox", { name: "选择整个 CALCE" })).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "数据根目录" })).toBeInTheDocument()
    expect(screen.getByText(/目录索引已就绪/)).toBeInTheDocument()
    expect(screen.getAllByRole("link", { name: "新建数据集" }).length).toBeGreaterThan(0)

    await user.click(screen.getByRole("button", { name: "数据集划分" }))

    expect(await screen.findByRole("heading", { name: "数据集划分" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "导入 JSON" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "合并数据集" })).toBeInTheDocument()
    expect(screen.getByText(/目录索引已就绪/)).toBeInTheDocument()
    expect(screen.getByText("数据来源", { exact: true })).toBeInTheDocument()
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

    expect(await screen.findByText("实验室数据")).toBeInTheDocument()
    expect(screen.queryByText("数据根目录加载失败：网络不可用")).not.toBeInTheDocument()
  })

  it("polls dataset roots every five minutes instead of every thirty seconds", async () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval")
    renderPage()

    expect(await screen.findByText("实验室数据")).toBeInTheDocument()
    const delays = setIntervalSpy.mock.calls.map(([, delay]) => delay)
    expect(delays).toContain(300_000)
    expect(delays).not.toContain(30_000)
  })

  it("refreshes dataset roots when the window regains focus", async () => {
    renderPage()

    expect(await screen.findByText("实验室数据")).toBeInTheDocument()
    expect(api.datasetRoots).toHaveBeenCalledTimes(1)

    act(() => {
      window.dispatchEvent(new Event("visibilitychange"))
    })

    await waitFor(() => expect(api.datasetRoots).toHaveBeenCalledTimes(2))
  })
})
