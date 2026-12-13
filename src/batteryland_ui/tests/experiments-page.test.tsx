import { fireEvent, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import ExperimentsPage from "../src/pages/experiments"
import FederatedExperimentsPage from "../src/pages/federated-experiments"
import { renderWithProviders } from "./render"

vi.mock("../src/api/client", () => ({
  api: {
    experiments: vi.fn(),
    stop: vi.fn(),
    deleteExperiment: vi.fn(),
    federatedServerStatus: vi.fn(),
  },
}))

const item = {
  id: "experiment-a",
  name: "循环寿命模型",
  kind: "train",
  state: "succeeded",
  revision: 1,
  created_at: "2026-11-01T00:00:00Z",
  requested_device: "auto",
  effective_device: "cuda:0",
  actual_device: "cuda:0",
  actual_gpu_uuid: null,
  execution: null,
  collection: {},
}

function renderPage() {
  return renderWithProviders(<ExperimentsPage />, { entry: "/experiments" })
}

describe("experiments empty states", () => {
  beforeEach(() => {
    vi.mocked(api.experiments).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 30,
    })
  })

  it("shows the first action when there are truly no experiments", async () => {
    renderPage()

    expect(await screen.findByText("还没有实验")).toBeInTheDocument()
    expect(screen.getByText("创建一个实验，训练后会出现在这里。")).toBeInTheDocument()
    expect(api.experiments).toHaveBeenCalledWith(
      expect.objectContaining({ federated: false, page: 1, page_size: 30 }),
      expect.anything(),
    )
    expect(screen.getByText("联邦实验在「联邦学习」中管理。")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "前往联邦实验" })).toHaveAttribute(
      "href",
      "/federated/experiments",
    )
    const createLinks = screen.getAllByRole("link", { name: "新建实验" })
    expect(createLinks).toHaveLength(2)
    for (const link of createLinks) expect(link).toHaveAttribute("href", "/experiments/new")
  })

  it("separates a search with no match from an empty list", async () => {
    vi.mocked(api.experiments).mockImplementation(async (params) =>
      params?.q
        ? { items: [], total: 0, page: 1, page_size: 30 }
        : { items: [item], total: 1, page: 1, page_size: 30 },
    )
    renderPage()
    expect(await screen.findByText("循环寿命模型")).toBeInTheDocument()

    fireEvent.change(screen.getByRole("textbox", { name: "搜索实验" }), {
      target: { value: "missing" },
    })

    expect(await screen.findByText("没有匹配的实验")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "清除搜索和筛选" }))

    await waitFor(() => expect(screen.getByRole("textbox", { name: "搜索实验" })).toHaveValue(""))
    expect(await screen.findByText("循环寿命模型")).toBeInTheDocument()
  })
})

describe("federated experiments page", () => {
  beforeEach(() => {
    vi.mocked(api.experiments).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 30,
    })
    vi.mocked(api.federatedServerStatus).mockResolvedValue({
      status: "stopped",
      url: null,
      error: null,
      rooms: [],
      strategies: [],
    })
  })

  it("lists only federated experiments and creates them from here", async () => {
    renderWithProviders(<FederatedExperimentsPage />, { entry: "/federated/experiments" })

    expect(await screen.findByRole("heading", { name: "联邦实验" })).toBeInTheDocument()
    expect(
      screen.getByText("创建联邦实验，客户端加入时各自选择数据集；服务端负责协调和聚合。"),
    ).toBeInTheDocument()
    expect(api.experiments).toHaveBeenCalledWith(
      expect.objectContaining({ federated: true, page: 1, page_size: 30 }),
      expect.anything(),
    )
    expect(await screen.findByText("还没有联邦实验")).toBeInTheDocument()
    expect(await screen.findByText("联邦服务端未启动，启动实验前请先启动服务端。")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "前往服务端" })).toHaveAttribute("href", "/federated/server")
    const createLinks = screen.getAllByRole("link", { name: "新建联邦实验" })
    expect(createLinks).toHaveLength(2)
    for (const link of createLinks) expect(link).toHaveAttribute("href", "/experiments/new?task=federated")
  })
})
