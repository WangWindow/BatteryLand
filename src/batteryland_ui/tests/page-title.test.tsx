import { render, screen } from "@testing-library/react"
import { Route, Routes } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { AnalysisRunDetail } from "../src/api/types"
import { NotFound } from "../src/app/not-found"
import { PageHeader } from "../src/components/layout"
import AnalysisRunDetailPage from "../src/pages/analysis-run-detail"
import { renderWithProviders } from "./render"

vi.mock("../src/api/client", () => ({
  api: {
    analysisRunMeta: vi.fn().mockResolvedValue({ kinds: [], states: [] }),
    analysisRun: vi.fn(),
    rerunAnalysisRun: vi.fn(),
    archiveAnalysisRun: vi.fn(),
  },
}))

const detail: AnalysisRunDetail = {
  id: "run-1",
  kind: "battery_index",
  title: "全库分析索引",
  state: "succeeded",
  progress_done: 30,
  progress_total: 30,
  progress_unit: "块电池",
  params: {},
  summary: null,
  error: null,
  scheduler_job_id: null,
  created_at: "2026-12-05T10:00:00Z",
  started_at: null,
  finished_at: null,
  archived_at: null,
  result: null,
}

describe("usePageTitle", () => {
  it("sets the tab title from PageHeader on a page that uses it", () => {
    render(<PageHeader title="调度与资源" />)
    expect(document.title).toBe("调度与资源 · BatteryLand")
  })

  it("sets the tab title on the not-found page, which has no PageHeader", () => {
    renderWithProviders(
      <Routes>
        <Route path="*" element={<NotFound />} />
      </Routes>,
      { entry: "/analysis/runs/run-1" },
    )
    expect(screen.getByRole("heading", { name: "页面不存在" })).toBeInTheDocument()
    expect(document.title).toBe("页面不存在 · BatteryLand")
  })

  it("titles the analysis run detail page, which keeps its own header", async () => {
    vi.mocked(api.analysisRun).mockResolvedValue(detail)
    renderWithProviders(
      <Routes>
        <Route path="/analysis/runs/:id" element={<AnalysisRunDetailPage />} />
      </Routes>,
      { entry: "/analysis/runs/run-1" },
    )
    expect(await screen.findByRole("heading", { name: "全库分析索引" })).toBeInTheDocument()
    expect(document.title).toBe("全库分析索引 · BatteryLand")
  })
})
