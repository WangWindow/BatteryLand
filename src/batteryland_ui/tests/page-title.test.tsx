import { render, screen } from "@testing-library/react"
import { Route, Routes } from "react-router-dom"
import { describe, expect, it } from "vitest"
import { NotFound } from "../src/app/not-found"
import { PageHeader } from "../src/components/layout"
import { renderWithProviders } from "./render"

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
})
