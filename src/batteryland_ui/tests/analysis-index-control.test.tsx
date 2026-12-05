import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { Job } from "../src/api/types"
import { AnalysisIndexControl } from "../src/components/analysis-index-control"

vi.mock("../src/api/client", () => ({
  api: {
    batteryAnalysisIndex: vi.fn(),
    schedulerJobs: vi.fn(),
    startAnalysisIndexJob: vi.fn(),
    pauseAnalysisIndexJob: vi.fn(),
    resumeAnalysisIndexJob: vi.fn(),
  },
}))

const status = {
  state: "idle" as "idle" | "running" | "paused",
  queued: 0,
  active: 0,
  total: 1720,
  analyzed: 10,
  failed: 0,
  pending: 1710,
  active_files: [] as string[],
  workers: 4,
  current: null as { battery_id: string; action: string; file_name: string } | null,
}

function analysisJob(state: Job["state"], id = "job-1"): Job {
  return {
    id,
    kind: "analysis_index",
    name: "电池分析索引",
    state,
    requested_device: "auto",
    assigned_device: state === "queued" ? null : "cpu",
    created_at: "2026-12-05T09:00:00Z",
    started_at: state === "queued" ? null : "2026-12-05T09:00:02Z",
    finished_at: null,
    progress: null,
    error: null,
    experiment_id: null,
  }
}

function renderControl(props: { sourceIds?: string[]; compact?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <AnalysisIndexControl {...props} />
    </QueryClientProvider>,
  )
}

describe("analysis index control", () => {
  beforeEach(() => {
    vi.mocked(api.batteryAnalysisIndex).mockResolvedValue({ ...status })
    vi.mocked(api.schedulerJobs).mockResolvedValue([])
    vi.mocked(api.startAnalysisIndexJob).mockResolvedValue(analysisJob("queued", "job-new"))
    vi.mocked(api.pauseAnalysisIndexJob).mockResolvedValue(analysisJob("paused"))
    vi.mocked(api.resumeAnalysisIndexJob).mockResolvedValue(analysisJob("queued"))
  })

  it("starts the index job for every battery when no source is given", async () => {
    renderControl()
    expect(await screen.findByText(/已分析 10 \/ 1,?720 块电池/)).toBeInTheDocument()
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "10")
    fireEvent.click(screen.getByRole("button", { name: "建立分析索引" }))
    await waitFor(() => expect(api.startAnalysisIndexJob).toHaveBeenCalledWith(undefined))
  })

  it("limits a new job to the given sources", async () => {
    renderControl({ sourceIds: ["source-a"] })
    expect(await screen.findByText(/已分析 10 \/ 1,?720 块电池/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "建立分析索引" }))
    await waitFor(() => expect(api.startAnalysisIndexJob).toHaveBeenCalledWith(["source-a"]))
  })

  it("shows the running file and pauses the scheduler job", async () => {
    vi.mocked(api.batteryAnalysisIndex).mockResolvedValue({
      ...status,
      state: "running",
      queued: 9,
      active: 4,
      current: { battery_id: "b1", action: "analyze", file_name: "cell.pkl" },
      active_files: ["cell.pkl", "cell-2.pkl", "cell-3.pkl", "cell-4.pkl"],
      workers: 4,
    })
    vi.mocked(api.schedulerJobs).mockResolvedValue([
      analysisJob("running"),
      analysisJob("queued", "job-queued"),
    ])
    renderControl()
    expect(await screen.findByText("正在读取 cell.pkl 等 4 个文件")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "暂停" }))
    await waitFor(() => expect(api.pauseAnalysisIndexJob).toHaveBeenCalledWith("job-1"))
  })

  it("offers to resume a paused job and to recheck a complete one", async () => {
    vi.mocked(api.batteryAnalysisIndex).mockResolvedValue({ ...status, state: "paused" })
    vi.mocked(api.schedulerJobs).mockResolvedValue([analysisJob("paused")])
    const paused = renderControl()
    fireEvent.click(await screen.findByRole("button", { name: "继续" }))
    await waitFor(() => expect(api.resumeAnalysisIndexJob).toHaveBeenCalledWith("job-1"))
    paused.unmount()

    vi.mocked(api.batteryAnalysisIndex).mockResolvedValue({
      ...status,
      analyzed: 1720,
      pending: 0,
    })
    vi.mocked(api.schedulerJobs).mockResolvedValue([])
    renderControl()
    expect(await screen.findByRole("button", { name: "检查新文件" })).toBeInTheDocument()
    expect(screen.queryByRole("progressbar")).toHaveAttribute("aria-valuenow", "1720")
  })

  it("shows a queued job with one line explaining scheduler admission", async () => {
    vi.mocked(api.schedulerJobs).mockResolvedValue([analysisJob("queued")])
    renderControl({ compact: true })
    expect(await screen.findByText("已排队，调度器分配资源后开始。")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "暂停" })).toBeNull()
    expect(screen.queryByRole("button", { name: "继续" })).toBeNull()
    expect(screen.queryByRole("button", { name: "建立分析索引" })).toBeNull()
  })

  it("explains an index that paused itself after a storage failure", async () => {
    vi.mocked(api.batteryAnalysisIndex).mockResolvedValue({
      ...status,
      state: "paused",
      failed: 3,
      error: "Storage operation could not be completed (no such column: details)",
    })
    vi.mocked(api.schedulerJobs).mockResolvedValue([analysisJob("paused")])
    renderControl()
    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent("索引已自动暂停")
    expect(alert).toHaveTextContent("no such column: details")
    expect(screen.getByRole("button", { name: "继续" })).toBeInTheDocument()
    expect(screen.queryByText(/已分析的结果会保留/)).toBeNull()
  })

  it("reports a failed request next to the control", async () => {
    vi.mocked(api.batteryAnalysisIndex).mockRejectedValue(new Error("分析服务不可用"))
    renderControl({ compact: true })
    expect(await screen.findByText(/分析服务不可用/)).toBeInTheDocument()
    expect(screen.queryByRole("progressbar")).toBeNull()
  })
})
