import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { FederatedServerStatus } from "../src/api/client/federated-server"
import FederatedServerPage from "../src/pages/federated-server"
import { renderWithProviders } from "./render"

vi.mock("../src/api/client", () => ({
  api: {
    federatedServerStatus: vi.fn(),
    startFederatedServer: vi.fn(),
    stopFederatedServer: vi.fn(),
  },
}))

const strategies = [
  { name: "fedavg", description: "按样本数加权平均客户端更新。" },
  { name: "fedprox", description: "本地训练时加入向全局模型靠拢的惩罚项。" },
]

const stopped: FederatedServerStatus = {
  status: "stopped",
  url: null,
  error: null,
  rooms: [],
  strategies,
}

const starting: FederatedServerStatus = {
  status: "starting",
  url: null,
  error: null,
  rooms: [],
  strategies,
}

const running: FederatedServerStatus = {
  status: "running",
  url: "http://127.0.0.1:8317",
  error: null,
  rooms: [
    {
      room_id: "room-waiting",
      name: "CALCE 联邦",
      status: "waiting",
      round: 0,
      rounds: 5,
      expected_clients: 2,
      joined: 1,
      best_round: null,
      failure: null,
    },
    {
      room_id: "room-training",
      name: "MATR 联邦",
      status: "training",
      round: 2,
      rounds: 5,
      expected_clients: 3,
      joined: 3,
      best_round: null,
      failure: null,
    },
    {
      room_id: "room-failed",
      name: "失效房间",
      status: "failed",
      round: 3,
      rounds: 5,
      expected_clients: 3,
      joined: 2,
      best_round: null,
      failure: { reason: "too_few_updates", detail: "第 2 轮仅收到 1 份更新。" },
    },
  ],
  strategies,
}

const failed: FederatedServerStatus = {
  status: "failed",
  url: null,
  error: "端口 8317 已被占用。",
  rooms: [],
  strategies,
}

let current: FederatedServerStatus

function renderPage() {
  return renderWithProviders(<FederatedServerPage />)
}

beforeEach(() => {
  current = stopped
  vi.mocked(api.federatedServerStatus).mockImplementation(async () => current)
  vi.mocked(api.startFederatedServer).mockImplementation(async () => {
    current = running
    return running
  })
  vi.mocked(api.stopFederatedServer).mockImplementation(async () => {
    current = stopped
    return stopped
  })
})

describe("federated server page", () => {
  it("shows a stopped server, the empty room list and the runnable strategies", async () => {
    current = stopped
    renderPage()

    expect(await screen.findByRole("heading", { level: 1, name: "服务端" })).toBeInTheDocument()
    expect(
      screen.getByText("建房间、下发全局模型、聚合各客户端的更新；由平台在本机启动和管理。"),
    ).toBeInTheDocument()
    expect(await screen.findByText("未启动")).toBeInTheDocument()
    expect(screen.queryByText("地址")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "启动服务端" })).toBeEnabled()
    expect(screen.queryByRole("button", { name: "停止服务端" })).not.toBeInTheDocument()
    expect(screen.getByText("还没有房间")).toBeInTheDocument()
    expect(screen.getByText("策略在每个实验的房间设置里选择，建房时交给服务端执行。")).toBeInTheDocument()
    expect(screen.getByText("fedavg")).toBeInTheDocument()
    expect(screen.getByText("fedprox")).toBeInTheDocument()
  })

  it("shows a starting server without an action button", async () => {
    current = starting
    renderPage()

    expect(await screen.findByText("启动中")).toBeInTheDocument()
    expect(screen.getByText("服务端正在启动，就绪后会显示地址。")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "启动服务端" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "停止服务端" })).not.toBeInTheDocument()
  })

  it("shows a running server with its address and the rooms", async () => {
    current = running
    renderPage()

    expect(await screen.findByText("运行中")).toBeInTheDocument()
    expect(screen.getByText("http://127.0.0.1:8317")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "停止服务端" })).toBeEnabled()
    expect(screen.queryByRole("button", { name: "启动服务端" })).not.toBeInTheDocument()
    expect(screen.getByText("CALCE 联邦")).toBeInTheDocument()
    expect(screen.getByText("等待客户端加入")).toBeInTheDocument()
    expect(screen.getByText("训练中")).toBeInTheDocument()
    expect(screen.getByText("失败")).toBeInTheDocument()
    expect(screen.getByText("第 2 / 5 轮")).toBeInTheDocument()
    expect(screen.getByText("已加入 2 / 需要 3")).toBeInTheDocument()
    expect(screen.getByText("第 2 轮仅收到 1 份更新。")).toBeInTheDocument()
  })

  it("shows a failed start with its reason and offers a restart", async () => {
    current = failed
    renderPage()

    expect(await screen.findByText("启动失败")).toBeInTheDocument()
    expect(screen.getByText("端口 8317 已被占用。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "启动服务端" })).toBeEnabled()
    expect(screen.queryByRole("button", { name: "停止服务端" })).not.toBeInTheDocument()
  })

  it("starts and stops the server, refreshing the status after each action", async () => {
    const user = userEvent.setup()
    current = stopped
    renderPage()

    await user.click(await screen.findByRole("button", { name: "启动服务端" }))
    expect(api.startFederatedServer).toHaveBeenCalledTimes(1)
    expect(await screen.findByText("运行中")).toBeInTheDocument()
    expect(await screen.findByText("http://127.0.0.1:8317")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "停止服务端" }))
    expect(api.stopFederatedServer).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByText("未启动")).toBeInTheDocument())
    expect(screen.getByRole("button", { name: "启动服务端" })).toBeInTheDocument()
  })
})
