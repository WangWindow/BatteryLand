import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { SearchField, TotalCount } from "../src/components/list-toolbar"

describe("SearchField", () => {
  it("renders one search input with its accessible name and the leading icon", () => {
    render(<SearchField label="搜索实验" placeholder="搜索实验名称或 ID…" value="" onChange={() => {}} />)
    const input = screen.getByRole("textbox", { name: "搜索实验" })
    expect(input).toHaveAttribute("placeholder", "搜索实验名称或 ID…")
    expect(input).toHaveClass("pl-8")
    const icon = input.parentElement?.querySelector("svg")
    expect(icon).toHaveAttribute("aria-hidden", "true")
    expect(icon).toHaveClass("absolute", "size-4")
  })

  it("reports the text instead of the change event", () => {
    const onChange = vi.fn()
    render(<SearchField label="搜索权重" value="" onChange={onChange} />)
    fireEvent.change(screen.getByRole("textbox", { name: "搜索权重" }), { target: { value: "CPMLP" } })
    expect(onChange).toHaveBeenCalledWith("CPMLP")
  })

  it("keeps an explicit width, icon size and span wrapper for dialog toolbars", () => {
    const { container } = render(
      <SearchField
        as="span"
        label="搜索编号"
        className="sm:max-w-none"
        iconClassName="size-3.5"
        value=""
        onChange={() => {}}
      />,
    )
    expect(container.firstElementChild?.tagName).toBe("SPAN")
    expect(container.firstElementChild).toHaveClass("sm:max-w-none")
    expect(container.querySelector("svg")).toHaveClass("size-3.5")
  })
})

describe("TotalCount", () => {
  it("renders a localized total with its unit", () => {
    render(<TotalCount total={1234} />)
    expect(screen.getByText("1,234 项")).toHaveClass("ml-auto", "text-xs", "text-muted-foreground")
  })

  it("keeps the em dash while the total is unknown", () => {
    render(<TotalCount total={undefined} suffix="项匹配" />)
    expect(screen.getByText("— 项匹配")).toBeInTheDocument()
  })

  it("can keep a bare em dash when a page previously hid the unit", () => {
    render(<TotalCount total={undefined} fallback="—" />)
    expect(screen.getByText("—")).toBeInTheDocument()
  })
})
