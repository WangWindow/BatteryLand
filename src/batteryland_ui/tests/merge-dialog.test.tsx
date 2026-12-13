import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { Schema, Split } from "../src/api/types"
import { MergeDialog } from "../src/features/splits/merge-dialog"
import { mergeCreateReason, mergeSourceRefs, toggleMergeSource } from "../src/features/splits/merge-model"
import { renderWithProviders } from "./render"

vi.mock("../src/api/client", () => ({
  api: {
    splits: vi.fn(),
    previewSplitMerge: vi.fn(),
    mergeSplits: vi.fn(),
  },
}))

const now = "2026-12-13T10:00:00Z"

function split(id: string, name: string, counts: Split["counts"]): Split {
  return {
    id,
    name,
    sources: [{ source_id: "11111111-1111-4111-8111-111111111111", source_revision: 1 }],
    origin: "created",
    source_ref: null,
    read_only: false,
    execution_ready: true,
    resolution: { matched: 0, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
    revision: 1,
    head_version: 1,
    version: 1,
    counts,
    payload: null,
    statistics: null,
    created_at: now,
  }
}

const first = split("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "CALCE 训练集 A", {
  train: 9,
  val: 2,
  test: 2,
})
const second = split("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "CALCE 训练集 B", {
  train: 8,
  val: 2,
  test: 3,
})
const third = split("cccccccc-cccc-4ccc-8ccc-cccccccccccc", "CALCE 训练集 C", {
  train: 9,
  val: 2,
  test: 2,
})

const preview: Schema["MergePreview"] = {
  sources: [
    { id: first.id, version: 1, name: first.name, counts: { train: 9, val: 2, test: 2 } },
    { id: second.id, version: 1, name: second.name, counts: { train: 8, val: 2, test: 3 } },
  ],
  counts: { all: 13, train: 10, val: 2, test: 1 },
  conflicts: [
    {
      battery_id: "battery-1",
      file_name: "CS2_35.csv",
      source_id: "11111111-1111-4111-8111-111111111111",
      source_name: "CALCE",
      partitions: ["train", "test"],
      sources: [
        { id: first.id, version: 1, name: first.name, partition: "train" },
        { id: second.id, version: 1, name: second.name, partition: "test" },
      ],
    },
  ],
  execution_ready: false,
  resolution: {
    matched: 12,
    missing: 1,
    ambiguous: 0,
    duplicates: 0,
    issues: [{ file_name: "MISSING.pkl", status: "missing" }],
  },
}

const created = {
  ...first,
  id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  name: "合并后的数据集",
  merged_from: [
    { id: first.id, version: 1, name: first.name },
    { id: second.id, version: 1, name: second.name },
  ],
}

beforeEach(() => {
  vi.mocked(api.splits).mockResolvedValue({
    items: [first, second, third],
    total: 3,
    page: 1,
    page_size: 200,
  })
  vi.mocked(api.previewSplitMerge).mockResolvedValue(preview)
  vi.mocked(api.mergeSplits).mockResolvedValue(created)
})

describe("merge model", () => {
  it("keeps conflict-only merges creatable and blocks only an empty selection or name", () => {
    expect(mergeCreateReason(0, "合并")).toBe("请选择至少一个逻辑数据集")
    expect(mergeCreateReason(2, "   ")).toBe("请填写新逻辑数据集名称")
    expect(mergeCreateReason(2, "合并")).toBeNull()
    expect(toggleMergeSource([], first.id)).toEqual([first.id])
    expect(toggleMergeSource([first.id, second.id], first.id)).toEqual([second.id])
    expect(mergeSourceRefs([first, second, third], [third.id, first.id])).toEqual([
      { id: third.id, version: 1 },
      { id: first.id, version: 1 },
    ])
  })
})

describe("merge dialog", () => {
  it("previews conflicts, keeps creation enabled and reports the merged source", async () => {
    const user = userEvent.setup()
    const onCreated = vi.fn()
    const onClose = vi.fn()
    renderWithProviders(<MergeDialog onClose={onClose} onCreated={onCreated} />)

    const dialog = await screen.findByRole("dialog")
    const create = within(dialog).getByRole("button", { name: "合并并创建数据集" })
    expect(create).toBeDisabled()
    expect(within(dialog).getByText("请选择至少一个逻辑数据集")).toBeInTheDocument()

    const firstSource = await within(dialog).findByRole("checkbox", { name: `合并 ${first.name} v1` })
    await user.click(firstSource)
    await user.click(within(dialog).getByRole("checkbox", { name: `合并 ${second.name} v1` }))
    expect(within(dialog).getByText("请填写新逻辑数据集名称")).toBeInTheDocument()

    await user.type(within(dialog).getByRole("textbox", { name: "新逻辑数据集名称" }), "合并后的数据集")

    await waitFor(() =>
      expect(api.previewSplitMerge).toHaveBeenCalledWith(
        {
          sources: [
            { id: first.id, version: 1 },
            { id: second.id, version: 1 },
          ],
        },
        expect.anything(),
      ),
    )
    expect(await within(dialog).findByText("有 1 块电池同时出现在不同分组，已放入训练集")).toBeInTheDocument()
    expect(within(dialog).getByText("CS2_35.csv")).toBeInTheDocument()
    expect(within(dialog).getByText("CALCE")).toBeInTheDocument()
    expect(within(dialog).getByText(`训练集 · ${first.name} v1`)).toBeInTheDocument()
    expect(within(dialog).getByText(`测试集 · ${second.name} v1`)).toBeInTheDocument()
    expect(within(dialog).getByText("合并至训练集")).toBeInTheDocument()
    expect(within(dialog).getByLabelText("合并后的分组数量")).toHaveTextContent("10")
    expect(within(dialog).getByText("当前无法用于训练")).toBeInTheDocument()
    expect(within(dialog).getByText(/缺少 1 个文件。/)).toBeInTheDocument()
    expect(create).toBeEnabled()

    await user.click(create)
    expect(api.mergeSplits).toHaveBeenCalledWith({
      sources: [
        { id: first.id, version: 1 },
        { id: second.id, version: 1 },
      ],
      name: "合并后的数据集",
    })
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(onCreated.mock.calls[0][0]).toEqual(created)
    expect(onClose).not.toHaveBeenCalled()
  })

  it("filters the source list by name", async () => {
    const user = userEvent.setup()
    renderWithProviders(<MergeDialog onClose={vi.fn()} onCreated={vi.fn()} />)

    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByRole("textbox", { name: "搜索可合并的逻辑数据集" }), "训练集 B")

    expect(within(dialog).getByRole("checkbox", { name: `合并 ${second.name} v1` })).toBeInTheDocument()
    expect(within(dialog).queryByRole("checkbox", { name: `合并 ${first.name} v1` })).not.toBeInTheDocument()
  })
})
