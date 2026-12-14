import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { FederatedRoom } from "../src/api/client/experiments"
import type { Split } from "../src/api/types"
import { FederatedRoomPanel } from "../src/features/federated-room/room-panel"
import { renderWithProviders } from "./render"

vi.mock("../src/api/client", () => ({
  api: {
    federatedRoom: vi.fn(),
    joinFederatedClient: vi.fn(),
    splits: vi.fn(),
    federatedServerStatus: vi.fn(),
  },
}))

const experimentId = "experiment-fed"

function split(id: string, name: string, version: number): Split {
  return {
    id,
    name,
    version,
    execution_ready: true,
    counts: { train: 12, val: 2, test: 2 },
  } as unknown as Split
}

const datasets = {
  items: [split("split-a", "CALCE", 3), split("split-b", "MATR", 1)],
  total: 2,
  page: 1,
  page_size: 100,
}

type RoomInfo = NonNullable<FederatedRoom["room"]>

const waitingRoom: RoomInfo = {
  id: "room-1",
  name: "联邦演示",
  strategy: { name: "fedavg", parameters: {} },
  local_epochs: 1,
  status: "waiting",
  joined: 0,
  expected_clients: 2,
  rounds: 3,
  completed_rounds: 0,
  error: null,
}

const waiting: FederatedRoom = {
  room: waitingRoom,
  rounds: [],
  join_allowed: true,
  join_blocked_reason: null,
  clients: [],
}

const joined: FederatedRoom = {
  ...waiting,
  room: { ...waitingRoom, joined: 1 },
  clients: [
    {
      name: "客户端1",
      dataset: { id: "split-a", version: 3, name: "CALCE" },
      status: "training",
      detail: "第 1 / 3 轮",
      rounds: [],
      samples: null,
      final: null,
    },
  ],
}

function renderPanel(refetchWhileRunning = true) {
  return renderWithProviders(
    <FederatedRoomPanel experimentId={experimentId} refetchWhileRunning={refetchWhileRunning} />,
  )
}

beforeEach(() => {
  vi.mocked(api.splits).mockResolvedValue(datasets)
  vi.mocked(api.federatedServerStatus).mockResolvedValue({
    status: "stopped",
    url: null,
    error: null,
    rooms: [],
    strategies: [],
  })
  vi.mocked(api.federatedRoom).mockResolvedValue(waiting)
  vi.mocked(api.joinFederatedClient).mockResolvedValue({
    name: "客户端1",
    dataset: { id: "split-a", version: 3, name: "CALCE" },
    status: "preparing",
    detail: null,
  })
})

describe("federated room panel", () => {
  it("states the waiting room, the accepted clients and a disabled reason", async () => {
    vi.mocked(api.federatedRoom).mockResolvedValue({
      ...joined,
      join_allowed: false,
      join_blocked_reason: "房间已满。",
    })
    renderPanel()

    expect(await screen.findByText("等待客户端加入（已加入 1 / 需要 2）")).toBeInTheDocument()
    expect(screen.getByText("客户端1")).toBeInTheDocument()
    expect(screen.getByText(/CALCE/)).toBeInTheDocument()
    expect(screen.getByText(/第 3 版/)).toBeInTheDocument()
    expect(screen.getByText("训练中")).toBeInTheDocument()
    expect(screen.getByText("第 1 / 3 轮")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "加入客户端" })).toBeDisabled()
    expect(screen.getByText("房间已满。")).toBeInTheDocument()
  })

  it("points at the server page until the room exists and the experiment is not running", async () => {
    vi.mocked(api.federatedRoom).mockResolvedValue({
      room: null,
      rounds: [],
      join_allowed: false,
      join_blocked_reason: null,
      clients: [],
    })
    renderPanel(false)

    expect(await screen.findByText("联邦服务端未启动，启动实验前请先启动服务端。")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "前往服务端" })).toHaveAttribute("href", "/federated/server")
    expect(screen.getByText("尚未创建房间，启动实验后创建。")).toBeInTheDocument()
  })

  it("shows the room before it is created and the other terminal states", async () => {
    vi.mocked(api.federatedRoom).mockResolvedValue({
      room: null,
      rounds: [],
      join_allowed: false,
      join_blocked_reason: null,
      clients: [],
    })
    const { unmount } = renderPanel()
    expect(await screen.findByText("尚未创建房间，启动实验后创建。")).toBeInTheDocument()
    unmount()

    vi.mocked(api.federatedRoom).mockResolvedValue({
      ...waiting,
      room: { ...waitingRoom, status: "training", completed_rounds: 2 },
    })
    const training = renderPanel()
    expect(await screen.findByText("训练中（已完成 2 / 3 轮）")).toBeInTheDocument()
    training.unmount()

    vi.mocked(api.federatedRoom).mockResolvedValue({
      ...waiting,
      join_allowed: false,
      join_blocked_reason: "训练已完成。",
      room: { ...waitingRoom, status: "completed", completed_rounds: 3 },
    })
    renderPanel()
    expect(await screen.findByText("训练已完成")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "加入客户端" })).toBeDisabled()
  })
})

describe("join dialog", () => {
  it("prefills the next client name, explains privacy and joins with the picked dataset", async () => {
    const user = userEvent.setup()
    vi.mocked(api.federatedRoom).mockResolvedValueOnce(waiting).mockResolvedValue(joined)
    renderPanel()

    await user.click(await screen.findByRole("button", { name: "加入客户端" }))
    const dialog = await screen.findByRole("dialog")
    expect(
      within(dialog).getByText("客户端只使用你在这里选择的数据集，服务端和其他客户端不会知道它。"),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole("textbox", { name: "客户端名称" })).toHaveValue("客户端1")
    expect(within(dialog).getByText("请选择一个数据集划分。")).toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: "确认加入" })).toBeDisabled()

    await user.click(within(dialog).getByText(/CALCE · 第 3 版/))
    await expect(within(dialog).getByRole("button", { name: "确认加入" })).toBeEnabled()
    await user.click(within(dialog).getByRole("button", { name: "确认加入" }))

    await waitFor(() =>
      expect(api.joinFederatedClient).toHaveBeenCalledWith(experimentId, {
        name: "客户端1",
        split_id: "split-a",
        split_version: 3,
      }),
    )
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    expect(await screen.findByText("客户端1 已加入，正在准备数据集。")).toBeInTheDocument()
    expect(await screen.findByText("等待客户端加入（已加入 1 / 需要 2）")).toBeInTheDocument()
  })

  it("keeps the dialog open and shows the server's message when the join fails", async () => {
    const user = userEvent.setup()
    vi.mocked(api.joinFederatedClient).mockRejectedValue(new Error("客户端名称已被占用。"))
    renderPanel()

    await user.click(await screen.findByRole("button", { name: "加入客户端" }))
    const dialog = await screen.findByRole("dialog")
    await user.click(within(dialog).getByText(/MATR · 第 1 版/))
    await user.click(within(dialog).getByRole("button", { name: "确认加入" }))

    expect(await within(dialog).findByText("客户端名称已被占用。")).toBeInTheDocument()
    expect(screen.getByRole("dialog")).toBeInTheDocument()
  })
})
