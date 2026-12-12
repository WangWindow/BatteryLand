import { screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it } from "vitest"
import { NextStep, NextStepInline, NextStepJourney } from "../src/components/next-step"
import { Button } from "../src/components/ui/button"
import { renderWithProviders } from "./render"

function render(ui: React.ReactElement) {
  return renderWithProviders(<MemoryRouter>{ui}</MemoryRouter>, { router: false })
}

describe("NextStep", () => {
  it("renders one label, one sentence and the primary action first", () => {
    render(
      <NextStep
        title="实验已排队"
        actions={
          <>
            <Button size="sm">查看任务队列</Button>
            <Button size="sm" variant="outline">
              次要操作
            </Button>
          </>
        }
      >
        在「调度与资源」的「任务队列」查看位置和资源。
      </NextStep>,
    )

    expect(screen.getByRole("region", { name: "下一步" })).toBeInTheDocument()
    expect(screen.getByText("实验已排队")).toBeInTheDocument()
    expect(screen.getByText("在「调度与资源」的「任务队列」查看位置和资源。")).toBeInTheDocument()
    const buttons = screen.getAllByRole("button")
    expect(buttons.map((button) => button.textContent)).toEqual(["查看任务队列", "次要操作"])
  })

  it("uses a custom label for the journey and inline variants", () => {
    render(
      <>
        <NextStepInline action={<Button size="sm">打开分析记录</Button>}>
          分析已完成，记录已保存。
        </NextStepInline>
        <NextStepJourney
          title="开始使用"
          steps={[
            { label: "数据目录已配置", status: "done" },
            { label: "选择电池并创建数据集", status: "current" },
            { label: "新建实验", status: "upcoming" },
          ]}
        />
      </>,
    )

    expect(screen.getByText("分析已完成，记录已保存。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "打开分析记录" })).toBeInTheDocument()
    expect(screen.getByRole("region", { name: "开始使用" })).toBeInTheDocument()
    expect(screen.getByText("选择电池并创建数据集").closest("li")).toHaveAttribute("aria-current", "step")
  })
})
