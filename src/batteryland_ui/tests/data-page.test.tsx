import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { DataSource, Schema, Split } from "../src/api/types"
import { SelectionProvider } from "../src/app/context"
import DataPage from "../src/pages/data"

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
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter initialEntries={["/data"]}>
      <QueryClientProvider client={client}>
        <SelectionProvider>
          <DataPage />
        </SelectionProvider>
      </QueryClientProvider>
    </MemoryRouter>,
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
    expect(screen.getByRole("link", { name: "查看说明" })).toHaveAttribute("href", "/guide#电池与数据集")

    expect(await screen.findByText("CALCE 主数据集。")).toBeInTheDocument()

    expect(screen.getByText("batteryland.datasets.json 需要修正")).toBeInTheDocument()
    expect(screen.getByText("labels directory does not exist")).toBeInTheDocument()
    expect(screen.getByText("metadata/Life labels")).toBeInTheDocument()
  })

  it("shows the descriptor description under a dataset in the dataset table", async () => {
    renderPage()
    const user = userEvent.setup()

    await user.click(screen.getByRole("button", { name: "数据集" }))

    await waitFor(() => expect(screen.getByRole("heading", { name: "数据根目录" })).toBeInTheDocument())
    expect(await screen.findByRole("button", { name: "CALCE" })).toBeInTheDocument()
    expect(screen.getByText("CALCE 主数据集。")).toBeInTheDocument()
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
