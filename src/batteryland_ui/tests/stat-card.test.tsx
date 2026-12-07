import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { StatCard } from "../src/components/common"

describe("StatCard", () => {
  it("renders a 12px label above a 24px tabular value", () => {
    render(<StatCard label="预测记录" value="1,234" unit="块" />)
    expect(screen.getByText("预测记录")).toHaveClass("text-xs")
    const value = screen.getByText("1,234")
    expect(value).toHaveClass("text-2xl")
    expect(value).toHaveClass("font-semibold")
    expect(value).toHaveClass("tabular-nums")
    expect(screen.getByText("块")).toHaveClass("text-xs")
  })

  it("accepts any node as the value so pages can keep their loaders", () => {
    render(<StatCard label="等待任务" value={<span data-testid="loader" />} />)
    expect(screen.getByTestId("loader")).toBeInTheDocument()
  })
})
