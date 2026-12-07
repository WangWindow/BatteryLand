import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { QueryState } from "../src/components/query-state"

describe("QueryState", () => {
  it("shows the loading state and hides children while pending", () => {
    render(
      <QueryState pending>
        <p>列表</p>
      </QueryState>,
    )
    expect(screen.getByRole("status")).toHaveTextContent("正在加载")
    expect(screen.queryByText("列表")).not.toBeInTheDocument()
  })

  it("uses a custom loading label", () => {
    render(
      <QueryState pending loadingLabel="正在读取模型权重">
        <p>列表</p>
      </QueryState>,
    )
    expect(screen.getByRole("status")).toHaveTextContent("正在读取模型权重")
  })

  it("renders the empty node when the query has no rows", () => {
    render(
      <QueryState pending={false} empty={<p>没有匹配的记录</p>}>
        <p>列表</p>
      </QueryState>,
    )
    expect(screen.getByText("没有匹配的记录")).toBeInTheDocument()
    expect(screen.queryByText("列表")).not.toBeInTheDocument()
  })

  it("renders children when the query has rows", () => {
    render(
      <QueryState pending={false}>
        <p>列表</p>
      </QueryState>,
    )
    expect(screen.getByText("列表")).toBeInTheDocument()
  })

  it("shows the error above the content and retries on request", () => {
    const onRetry = vi.fn()
    render(
      <QueryState pending={false} error={new Error("读取失败")} onRetry={onRetry}>
        <p>列表</p>
      </QueryState>,
    )
    expect(screen.getByRole("alert")).toHaveTextContent("读取失败")
    expect(screen.getByText("列表")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "重试" }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})
