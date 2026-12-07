import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { Job, NodeResources } from "../src/api/types"
import SchedulerPage from "../src/pages/scheduler"

vi.mock("../src/api/client", () => ({
  api: {
    schedulerJobs: vi.fn(),
    resources: vi.fn(),
    scheduler: vi.fn(),
    stop: vi.fn(),
    clearJobs: vi.fn(),
    pauseAnalysisIndexJob: vi.fn(),
    resumeAnalysisIndexJob: vi.fn(),
    cancelAnalysisIndexJob: vi.fn(),
  },
}))

const now = "2026-12-05T10:00:00Z"

function job(patch: Partial<Job> & Pick<Job, "id" | "kind" | "name" | "state">): Job {
  return {
    force: false,
    requested_device: "auto",
    assigned_device: patch.state === "queued" ? null : "cuda:0",
    created_at: now,
    started_at: patch.state === "queued" ? null : "2026-12-05T10:00:02Z",
    finished_at: null,
    progress: null,
    error: null,
    experiment_id: patch.kind === "train" ? patch.id : null,
    ...patch,
  }
}

const node: NodeResources = {
  id: "node-abcdef123456",
  last_seen_at: now,
  resources: {
    cpu_percent: 23.4,
    memory_total: 32 * 1024 ** 3,
    memory_available: 20 * 1024 ** 3,
    gpus: [
      {
        cuda_index: 0,
        uuid: "GPU-0",
        total_bytes: 24 * 1024 ** 3,
        free_bytes: 16 * 1024 ** 3,
        memory_used_bytes: 8 * 1024 ** 3,
        utilization_percent: 45,
        process_pids: null,
        slots_total: 4,
        slots_used: 2,
        reason: null,
      },
      {
        cuda_index: 1,
        uuid: "GPU-1",
        total_bytes: 24 * 1024 ** 3,
        free_bytes: 24 * 1024 ** 3,
        memory_used_bytes: 0,
        utilization_percent: 0,
        process_pids: null,
        slots_total: 4,
        slots_used: 0,
        reason: null,
      },
    ],
    reason: null,
  },
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <SchedulerPage />
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

const indexProgress = { analyzed: 420, failed: 3, pending: 1297, total: 1720, job_total: 0, job_done: 0 }

describe("scheduler page", () => {
  beforeEach(() => {
    vi.mocked(api.schedulerJobs).mockResolvedValue([])
    vi.mocked(api.resources).mockResolvedValue([node])
    vi.mocked(api.scheduler).mockResolvedValue({
      enabled: true,
      node_id: "node-abcdef123456",
      last_action: null,
      reason: null,
    })
    vi.mocked(api.stop).mockResolvedValue({} as never)
    vi.mocked(api.pauseAnalysisIndexJob).mockResolvedValue(
      job({
        id: "index-running",
        kind: "analysis_index",
        name: "电池索引",
        state: "paused",
        progress: indexProgress,
      }),
    )
    vi.mocked(api.resumeAnalysisIndexJob).mockResolvedValue(
      job({
        id: "index-paused",
        kind: "analysis_index",
        name: "暂停索引",
        state: "queued",
        progress: indexProgress,
      }),
    )
    vi.mocked(api.cancelAnalysisIndexJob).mockResolvedValue(
      job({
        id: "index-running",
        kind: "analysis_index",
        name: "电池索引",
        state: "cancelled",
        progress: indexProgress,
      }),
    )
  })

  it("keeps one table ordered as waiting, active and recently finished", async () => {
    vi.mocked(api.schedulerJobs).mockResolvedValue([
      job({
        id: "train-done",
        kind: "train",
        name: "已完成训练",
        state: "succeeded",
        created_at: "2026-12-05T08:00:00Z",
        finished_at: "2026-12-05T08:30:00Z",
      }),
      job({
        id: "index-running",
        kind: "analysis_index",
        name: "电池索引",
        state: "running",
        created_at: "2026-12-05T09:30:00Z",
        progress: indexProgress,
      }),
      job({
        id: "index-waiting",
        kind: "analysis_index",
        name: "等待索引",
        state: "queued",
        created_at: "2026-12-05T09:20:00Z",
      }),
      job({
        id: "train-running",
        kind: "train",
        name: "运行训练",
        state: "running",
        created_at: "2026-12-05T09:10:00Z",
      }),
      job({
        id: "train-waiting",
        kind: "train",
        name: "等待训练",
        state: "queued",
        created_at: "2026-12-05T09:00:00Z",
      }),
    ])
    renderPage()
    const waiting = await screen.findByText("等待训练")
    expect(waiting).toBeInTheDocument()
    const rows = screen.getAllByRole("row").slice(1)
    expect(rows[0]).toHaveTextContent("等待训练")
    expect(rows[1]).toHaveTextContent("等待索引")
    expect(rows[2]).toHaveTextContent("运行训练")
    expect(rows[3]).toHaveTextContent("电池索引")
    expect(rows[4]).toHaveTextContent("已完成训练")
    expect(screen.getByRole("link", { name: "运行训练" })).toHaveAttribute(
      "href",
      "/experiments/train-running",
    )
    expect(screen.getByRole("progressbar", { name: "电池索引 分析进度" })).toHaveAttribute(
      "aria-valuenow",
      "423",
    )
    expect(screen.getByText("25%")).toBeInTheDocument()
    expect(screen.getByText("3 个文件读取失败")).toBeInTheDocument()
    expect(screen.getAllByText(/GPU 槽位 2 \/ 8/).length).toBeGreaterThan(0)
    const gpu = screen.getByTitle("GPU-0")
    expect(gpu).toHaveTextContent("槽位 2 / 4")
    expect(gpu).toHaveTextContent("显存 8.0 GB / 24.0 GB")
    expect(gpu).toHaveTextContent("空闲显存 16.0 GB")
  })

  it("enables index actions only in the allowed states", async () => {
    vi.mocked(api.schedulerJobs).mockResolvedValue([
      job({
        id: "index-running",
        kind: "analysis_index",
        name: "运行索引",
        state: "running",
        progress: indexProgress,
      }),
      job({
        id: "index-waiting",
        kind: "analysis_index",
        name: "等待索引",
        state: "queued",
        progress: indexProgress,
      }),
    ])
    renderPage()
    const running = (await screen.findByText("运行索引")).closest("tr")
    if (!running) throw new Error("Running index row is missing")
    expect(within(running).getByRole("button", { name: "暂停 运行索引" })).toBeEnabled()
    expect(within(running).getByRole("button", { name: "继续 运行索引" })).toBeDisabled()
    expect(within(running).getByRole("button", { name: "取消 运行索引" })).toBeEnabled()

    const waiting = screen.getByText("等待索引").closest("tr")
    if (!waiting) throw new Error("Waiting index row is missing")
    expect(within(waiting).getByRole("button", { name: "暂停 等待索引" })).toBeDisabled()
    expect(within(waiting).getByRole("button", { name: "继续 等待索引" })).toBeDisabled()
    expect(within(waiting).getByRole("button", { name: "取消 等待索引" })).toBeEnabled()
    expect(waiting).toHaveTextContent("等待调度器分配资源")
  })

  it("pauses, resumes and confirms cancelling the index job", async () => {
    let current = [
      job({
        id: "index-running",
        kind: "analysis_index",
        name: "电池索引",
        state: "running" as const,
        progress: indexProgress,
      }),
    ]
    vi.mocked(api.schedulerJobs).mockImplementation(async () => current)
    vi.mocked(api.pauseAnalysisIndexJob).mockImplementation(async () => {
      current = [{ ...current[0], state: "paused" }]
      return current[0]
    })
    vi.mocked(api.resumeAnalysisIndexJob).mockImplementation(async () => {
      current = [{ ...current[0], state: "queued" }]
      return current[0]
    })
    vi.mocked(api.cancelAnalysisIndexJob).mockImplementation(async () => {
      current = [{ ...current[0], state: "cancelled" }]
      return current[0]
    })
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: "暂停 电池索引" }))
    expect(await screen.findByRole("button", { name: "继续 电池索引" })).toBeEnabled()
    fireEvent.click(screen.getByRole("button", { name: "继续 电池索引" }))
    await waitFor(() => expect(api.resumeAnalysisIndexJob).toHaveBeenCalledWith("index-running"))
    fireEvent.click(await screen.findByRole("button", { name: "取消 电池索引" }))
    const dialog = await screen.findByRole("dialog")
    expect(dialog).toHaveTextContent("取消会清空尚未开始的分析任务")
    expect(api.cancelAnalysisIndexJob).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole("button", { name: "取消任务" }))
    await waitFor(() => expect(api.cancelAnalysisIndexJob).toHaveBeenCalledWith("index-running"))
  })

  it("shows this job's progress next to the coverage figures", async () => {
    vi.mocked(api.schedulerJobs).mockResolvedValue([
      job({
        id: "index-running",
        kind: "analysis_index",
        name: "重建分析索引",
        state: "running",
        progress: { ...indexProgress, job_total: 1720, job_done: 120 },
      }),
    ])
    renderPage()
    const row = (await screen.findByText("重建分析索引")).closest("tr")
    if (!row) throw new Error("Index row is missing")
    expect(row).toHaveTextContent("420 / 1,720")
    expect(screen.getByText("本次 120 / 1,720")).toBeInTheDocument()
    const bar = screen.getByRole("progressbar", { name: "重建分析索引 分析进度" })
    expect(bar).toHaveAttribute("aria-valuenow", "120")
    expect(bar).toHaveAttribute("aria-valuemax", "1720")
    expect(screen.getByText("7%")).toBeInTheDocument()
  })

  it("stops a running train job only after confirmation", async () => {
    vi.mocked(api.schedulerJobs).mockResolvedValue([
      job({ id: "train-running", kind: "train", name: "运行训练", state: "running" }),
    ])
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: "终止实验" }))
    const dialog = await screen.findByRole("dialog")
    expect(dialog).toHaveTextContent("运行训练")
    expect(api.stop).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole("button", { name: "终止实验" }))
    await waitFor(() => expect(api.stop).toHaveBeenCalledWith("train-running"))
  })

  it("clears finished jobs only after confirmation and reports the counts", async () => {
    let current = [
      job({ id: "train-running", kind: "train", name: "运行训练", state: "running" as const }),
      job({
        id: "train-done",
        kind: "train",
        name: "已完成训练",
        state: "succeeded" as const,
        created_at: "2026-12-05T08:00:00Z",
        finished_at: "2026-12-05T08:30:00Z",
      }),
      job({
        id: "train-failed",
        kind: "train",
        name: "失败训练",
        state: "failed" as const,
        created_at: "2026-12-05T07:00:00Z",
        finished_at: "2026-12-05T07:30:00Z",
      }),
    ]
    vi.mocked(api.schedulerJobs).mockImplementation(async () => current)
    vi.mocked(api.clearJobs).mockImplementation(async (category) => {
      const remove =
        category === "finished" ? ["succeeded"] : ["failed", "stopped", "cancelled", "needs_reconciliation"]
      current = current.filter((item) => !remove.includes(item.state))
      return { category, train: 1, analysis_index: 0, total: 1 }
    })
    renderPage()
    expect(await screen.findByText("可清理：已完成 1 ·")).toBeInTheDocument()
    expect(screen.getByText("异常 1")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "清理已完成" }))
    const dialog = await screen.findByRole("dialog")
    expect(dialog).toHaveTextContent("1 个已完成的任务")
    expect(dialog).toHaveTextContent("运行中和等待中的任务不受影响")
    expect(api.clearJobs).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole("button", { name: "清理任务" }))
    await waitFor(() => expect(api.clearJobs).toHaveBeenCalledWith("finished"))
    expect(await screen.findByRole("status")).toHaveTextContent("已清理 1 个任务")
    await waitFor(() => expect(screen.getByRole("button", { name: "清理已完成" })).toBeDisabled())
    expect(screen.getByRole("button", { name: "清理异常" })).toBeEnabled()
    expect(screen.queryByText("已完成训练")).not.toBeInTheDocument()
    expect(screen.getByText("运行训练")).toBeInTheDocument()
  })

  it("shows a failed action in the job row", async () => {
    vi.mocked(api.schedulerJobs).mockResolvedValue([
      job({
        id: "index-running",
        kind: "analysis_index",
        name: "电池索引",
        state: "running",
        progress: indexProgress,
      }),
    ])
    vi.mocked(api.pauseAnalysisIndexJob).mockRejectedValue(new Error("任务已被其他进程锁定"))
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: "暂停 电池索引" }))
    expect(await screen.findByRole("alert")).toHaveTextContent("任务已被其他进程锁定")
  })
})
