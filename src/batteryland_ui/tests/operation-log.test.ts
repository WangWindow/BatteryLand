import { describe, expect, it } from "vitest"
import type { OperationLogEntry, OperationLogMeta } from "../src/api/types"
import { categoryLabel, categoryOptions, entrySummary, targetDisplay } from "../src/lib/operation-log"

const meta: OperationLogMeta = {
  categories: [
    { value: "experiment", label: "实验" },
    { value: "scheduler", label: "调度任务" },
  ],
}

function entry(patch: Partial<OperationLogEntry> = {}): OperationLogEntry {
  return {
    id: "log-1",
    created_at: "2026-12-05T10:00:00Z",
    category: "experiment",
    action: "创建实验",
    target_kind: "experiment",
    target_id: "exp-1234567890abcdef",
    target_name: "基线训练",
    summary: "创建实验 基线训练",
    detail: {},
    actor: null,
    ...patch,
  }
}

describe("categoryOptions", () => {
  it("prepends the all-categories option and tolerates missing meta", () => {
    expect(categoryOptions(meta)).toEqual([
      { value: "", label: "全部类别" },
      { value: "experiment", label: "实验" },
      { value: "scheduler", label: "调度任务" },
    ])
    expect(categoryOptions(null)).toEqual([{ value: "", label: "全部类别" }])
    expect(categoryOptions(undefined)).toEqual([{ value: "", label: "全部类别" }])
  })
})

describe("categoryLabel", () => {
  it("uses the backend label and falls back to the raw value", () => {
    expect(categoryLabel(meta, "experiment")).toBe("实验")
    expect(categoryLabel(meta, "weights")).toBe("weights")
    expect(categoryLabel(null, "scheduler")).toBe("scheduler")
  })
})

describe("targetDisplay", () => {
  it("prefers the name, then a shortened id, else —", () => {
    expect(targetDisplay(entry())).toBe("基线训练")
    expect(targetDisplay(entry({ target_name: null }))).toBe("exp-123456…")
    expect(targetDisplay(entry({ target_name: null, target_id: "abc" }))).toBe("abc")
    expect(targetDisplay(entry({ target_name: null, target_id: null }))).toBe("—")
    expect(targetDisplay(entry({ target_name: "", target_id: null }))).toBe("—")
  })
})

describe("entrySummary", () => {
  it("drops summaries that repeat action and target", () => {
    expect(entrySummary(entry())).toBeNull()
    expect(entrySummary(entry({ summary: "创建实验" }))).toBeNull()
    expect(entrySummary(entry({ summary: "" }))).toBeNull()
    expect(entrySummary(entry({ summary: "创建实验 基线训练" }))).toBeNull()
    expect(entrySummary(entry({ summary: "创建实验「基线训练」" }))).toBeNull()
    expect(entrySummary(entry({ summary: "创建实验「基线训练」。" }))).toBeNull()
  })

  it("keeps summaries that add information", () => {
    const cleared = entry({
      category: "scheduler",
      action: "清理任务队列",
      target_name: null,
      target_id: null,
      summary: "清理任务队列：训练 2 个，分析索引 3 个",
    })
    expect(entrySummary(cleared)).toBe("清理任务队列：训练 2 个，分析索引 3 个")
    expect(entrySummary(entry({ summary: "创建实验 基线训练（随机种子 7）" }))).toBe(
      "创建实验 基线训练（随机种子 7）",
    )
    expect(entrySummary(entry({ action: "提交", summary: "提交基线训练" }))).toBeNull()
    expect(entrySummary(entry({ summary: "复制实验 基线训练 为 基线训练副本" }))).toBe(
      "复制实验 基线训练 为 基线训练副本",
    )
  })
})
