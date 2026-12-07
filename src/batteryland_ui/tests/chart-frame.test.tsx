import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { ChartFrame, ChartMessage } from "../src/components/chart-frame"

describe("ChartFrame", () => {
  it("wraps a chart in the bordered card", () => {
    const { container } = render(
      <ChartFrame>
        <div data-testid="chart" />
      </ChartFrame>,
    )
    expect(screen.getByTestId("chart")).toBeInTheDocument()
    expect(container.firstElementChild).toHaveClass("rounded-lg", "border", "border-border", "bg-card", "p-4")
  })
})

describe("ChartMessage", () => {
  it("centers a message in the default chart height", () => {
    const { container } = render(<ChartMessage>当前筛选没有电池。</ChartMessage>)
    const message = container.firstElementChild
    expect(message).toHaveTextContent("当前筛选没有电池。")
    expect(message).toHaveClass("h-[360px]", "text-center", "text-sm", "text-muted-foreground")
  })

  it("lets a chart override the height", () => {
    const { container } = render(<ChartMessage className="h-[420px]">暂无数据</ChartMessage>)
    expect(container.firstElementChild).toHaveClass("h-[420px]")
    expect(container.firstElementChild).not.toHaveClass("h-[360px]")
  })
})
