import { screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { Validation } from "../src/api/types"
import { EditorFooter } from "../src/features/experiment-editor/editor-footer"
import type { EditorController } from "../src/features/experiment-editor/use-experiment-editor"
import { renderWithProviders } from "./render"

const validResult: Validation = {
  valid: true,
  config: {},
  split: {},
  split_text: "{}",
  split_id: "split-a",
  split_version: 1,
  receipt: {},
  execution_supported: true,
  limitations: [],
  checkpoint: null,
}

function footerEditor(patch: Record<string, unknown> = {}): EditorController {
  return {
    validation: null,
    staleValidation: null,
    validationLimited: false,
    validationTitle: null,
    validationLines: [],
    validationDetail: "保存前需要校验配置。",
    validateBlocked: undefined,
    saveBlocked: undefined,
    busy: false,
    fingerprint: "current",
    validate: { isPending: false, isError: false, variables: undefined },
    save: { isPending: false, mutate: vi.fn() },
    validateCurrent: vi.fn(),
    jumpToTarget: vi.fn(),
    jumpToScope: vi.fn(),
    ...patch,
  } as unknown as EditorController
}

describe("experiment editor action hints", () => {
  it.each([
    "请在 batteryland.name 填写实验名称",
    "请先编辑或导入 YAML 配置",
    "请先修复 YAML",
    "普通数据划分和联邦划分只能填写一个",
    "请在 YAML 中填写联邦划分 ID",
    "联邦划分尚未加载",
    "请在 YAML 中选择或填写数据划分",
    "数据划分尚未加载",
    "数据划分尚未就绪",
  ])("shows validation and save block reason in the page for %s", (reason) => {
    renderWithProviders(
      <EditorFooter editor={footerEditor({ validateBlocked: reason, saveBlocked: reason })} />,
    )

    expect(screen.getByText(`校验不可用：${reason}`)).toBeVisible()
    expect(screen.getByText(`保存不可用：${reason}`)).toBeVisible()
  })

  it.each(["配置已变更，请重新校验", "请先校验配置", "配置未通过校验", "正在重新校验，请稍候"])(
    "shows the save block reason beside the actions for %s",
    (reason) => {
      renderWithProviders(<EditorFooter editor={footerEditor({ saveBlocked: reason })} />)

      expect(screen.getByText(`保存不可用：${reason}`)).toBeVisible()
    },
  )

  it("keeps pending, stale, failed, passing and problem states distinct", () => {
    const cases: Array<{ editor: EditorController; status: string }> = [
      {
        editor: footerEditor({
          validate: { isPending: true, isError: false, variables: { fingerprint: "current" } },
        }),
        status: "校验中",
      },
      {
        editor: footerEditor({
          staleValidation: validResult,
          validate: { isPending: true, isError: false, variables: { fingerprint: "older" } },
        }),
        status: "已修改待校验",
      },
      {
        editor: footerEditor({
          validate: { isPending: false, isError: true, variables: { fingerprint: "current" } },
        }),
        status: "校验失败",
      },
      {
        editor: footerEditor({ validation: validResult }),
        status: "通过",
      },
      {
        editor: footerEditor({
          validation: { ...validResult, valid: false },
          validationLimited: true,
          validationLines: [
            { code: "federated_rounds_invalid", text: "轮数必须是正整数。" },
            { code: "federated_local_epochs_invalid", text: "本地轮数必须是正整数。" },
          ],
        }),
        status: "有 2 处问题",
      },
    ]

    for (const { editor, status } of cases) {
      const view = renderWithProviders(<EditorFooter editor={editor} />)
      expect(screen.getByRole("status")).toHaveTextContent(`校验状态：${status}`)
      view.unmount()
    }
  })

  it("does not show an unqualified pass while local checks report errors", () => {
    const view = renderWithProviders(
      <EditorFooter editor={footerEditor({ validation: validResult })} localErrors={2} />,
    )

    expect(screen.getByRole("status")).toHaveTextContent("校验状态：通过")
    expect(screen.getByText("本地检查发现 2 处问题，保存前建议处理。")).toBeVisible()
    view.unmount()

    renderWithProviders(<EditorFooter editor={footerEditor({ validation: validResult })} />)
    expect(screen.queryByText(/本地检查发现/)).not.toBeInTheDocument()
  })
})
