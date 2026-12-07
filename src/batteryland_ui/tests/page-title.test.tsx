import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { AnalysisRunDetail } from "../src/api/types"
import { NotFound } from "../src/app/not-found"
import { PageHeader } from "../src/components/common"
import AnalysisRunDetailPage from "../src/pages/analysis-run-detail"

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

function Page({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/analysis/runs/run-1"]}>{children}</MemoryRouter>
    </QueryClientProvider>
  )
}

describe("usePageTitle", () => {
  it("sets the tab title from PageHeader on a page that uses it", () => {
    render(<PageHeader title="任务与资源" />)
    expect(document.title).toBe("任务与资源 · BatteryLand")
  })

  it("sets the tab title on the not-found page, which has no PageHeader", () => {
    render(
      <Page>
        <Routes>
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Page>,
    )
    expect(screen.getByRole("heading", { name: "页面不存在" })).toBeInTheDocument()
    expect(document.title).toBe("页面不存在 · BatteryLand")
  })

  it("titles the analysis run detail page, which keeps its own header", async () => {
    vi.mocked(api.analysisRun).mockResolvedValue(detail)
    render(
      <Page>
        <Routes>
          <Route path="/analysis/runs/:id" element={<AnalysisRunDetailPage />} />
        </Routes>
      </Page>,
    )
    expect(await screen.findByRole("heading", { name: "全库分析索引" })).toBeInTheDocument()
    expect(document.title).toBe("全库分析索引 · BatteryLand")
  })
})
