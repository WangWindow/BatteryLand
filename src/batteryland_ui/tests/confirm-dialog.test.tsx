import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { ConfirmDialog } from "../src/components/confirm-dialog"

function renderDialog(overrides: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) {
  const onConfirm = vi.fn()
  const onClose = vi.fn()
  render(
    <ConfirmDialog
      title="删除分析记录"
      description={<p>确定删除“CALCE 全库分析索引”吗？此操作无法撤销。</p>}
      confirmLabel="删除分析记录"
      onConfirm={onConfirm}
      onClose={onClose}
      {...overrides}
    />,
  )
  return { onConfirm, onClose }
}

describe("ConfirmDialog", () => {
  it("renders the same title, text and action names as the hand-built modals", () => {
    const { onConfirm, onClose } = renderDialog()
    const dialog = screen.getByRole("dialog", { name: "删除分析记录" })
    expect(dialog).toHaveTextContent("确定删除“CALCE 全库分析索引”吗？此操作无法撤销。")
    fireEvent.click(screen.getByRole("button", { name: "取消" }))
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole("button", { name: "删除分析记录" }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it("disables both actions and spins the confirm button while pending", () => {
    renderDialog({ pending: true })
    const confirm = screen.getByRole("button", { name: "删除分析记录" })
    expect(confirm).toBeDisabled()
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled()
    expect(confirm.querySelector(".animate-spin")).toBeInTheDocument()
  })

  it("shows an error notice inside the dialog", () => {
    renderDialog({ error: new Error("还有排队中的实验引用此权重") })
    expect(screen.getByRole("dialog")).toHaveTextContent("还有排队中的实验引用此权重")
  })

  it("keeps the confirm action locked until the typed name matches", () => {
    renderDialog({ requireText: { label: "输入名称以确认", value: "CALCE 全库分析索引" } })
    const confirm = screen.getByRole("button", { name: "删除分析记录" })
    expect(confirm).toBeDisabled()
    fireEvent.change(screen.getByLabelText("输入名称以确认"), { target: { value: "CALCE" } })
    expect(confirm).toBeDisabled()
    fireEvent.change(screen.getByLabelText("输入名称以确认"), {
      target: { value: "CALCE 全库分析索引" },
    })
    expect(confirm).toBeEnabled()
  })
})
