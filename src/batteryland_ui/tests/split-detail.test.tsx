import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { Battery, Schema, Split } from "../src/api/types"
import { SplitDetails } from "../src/features/splits/detail-dialog"
import { renderWithProviders } from "./render"

vi.mock("../src/api/client", () => ({
  api: {
    split: vi.fn(),
    sources: vi.fn(),
    splitMembers: vi.fn(),
  },
  download: vi.fn(),
}))

const splitId = "33333333-3333-4333-8333-333333333333"
const sourceId = "11111111-1111-4111-8111-111111111111"
const now = "2026-12-12T10:00:00Z"

function numericAttribute(): Schema["AttributeStatistics"] {
  return {
    kind: "numeric",
    valid_count: 1,
    missing_count: 0,
    unsupported_count: 0,
    min: 1,
    max: 2,
    mean: 1.5,
    categories: null,
  }
}

function statisticsScope(sampleCount: number, attribute: string): Schema["StatisticsScope"] {
  return { sample_count: sampleCount, attributes: { [attribute]: numericAttribute() } }
}

function battery(id: string, fileName: string): Battery {
  return {
    id,
    source_id: sourceId,
    file_name: fileName,
    relative_key: `CALCE/${fileName}`,
    parent_battery_id: null,
    metadata: {},
    availability: "available",
    file_size_bytes: 1024,
    modified_at_ns: null,
    created_at: now,
  }
}

const trainBattery = battery("battery-train", "train.pkl")
const valBattery = battery("battery-val", "val.pkl")
const testBattery = battery("battery-test", "test.pkl")
const allBatteries = [trainBattery, valBattery, testBattery]
const partitionBatteries = { train: trainBattery, val: valBattery, test: testBattery }

const split: Split = {
  id: splitId,
  name: "CALCE",
  sources: [{ id: sourceId, root_alias: "lab", revision: 1, source_revision: 1 }],
  origin: "builtin",
  source_ref: "datasets/batteryLife/data_split/CALCE.json",
  read_only: true,
  execution_ready: true,
  resolution: { matched: 3, missing: 0, ambiguous: 0, duplicates: 0, issues: [] },
  revision: 1,
  head_version: 1,
  version: 1,
  counts: { train: 1, val: 1, test: 1 },
  payload: {
    train: [trainBattery.id],
    val: [valBattery.id],
    test: [testBattery.id],
  },
  statistics: {
    schema_version: 1,
    scopes: {
      all: statisticsScope(3, "all_attr"),
      train: statisticsScope(1, "train_attr"),
      val: statisticsScope(1, "val_attr"),
      test: statisticsScope(1, "test_attr"),
    },
  },
  created_at: now,
}

beforeEach(() => {
  vi.mocked(api.split).mockResolvedValue(split)
  vi.mocked(api.sources).mockResolvedValue({ items: [], total: 0, page: 1, page_size: 50 })
  vi.mocked(api.splitMembers).mockImplementation(async (_id, partition) => {
    const items = partition
      ? [partitionBatteries[partition as keyof typeof partitionBatteries]]
      : allBatteries
    return { items, total: items.length, page: 1, page_size: 100 }
  })
})

function renderDialog() {
  return renderWithProviders(<SplitDetails id={splitId} close={vi.fn()} onDelete={vi.fn()} />)
}

describe("split detail partition scope", () => {
  it("drives statistics and members from the same selection", async () => {
    const user = userEvent.setup()
    renderDialog()

    const dialog = await screen.findByRole("dialog")
    const allTab = await within(dialog).findByRole("tab", { name: /全部/ })
    const valTab = within(dialog).getByRole("tab", { name: /验证集/ })

    expect(allTab).toHaveTextContent("3")
    expect(valTab).toHaveTextContent("1")
    expect(allTab).toHaveAttribute("aria-selected", "true")
    expect(within(dialog).getByText("all_attr")).toBeInTheDocument()

    await user.click(within(dialog).getByRole("button", { name: "查看电池成员" }))

    expect(await within(dialog).findByText("train.pkl")).toBeInTheDocument()
    expect(within(dialog).getByText("val.pkl")).toBeInTheDocument()
    expect(within(dialog).getByText("test.pkl")).toBeInTheDocument()
    expect(api.splitMembers).toHaveBeenCalledWith(splitId, undefined, 1, "", expect.anything())
    const trainRow = within(dialog).getByText("train.pkl").closest("tr")
    expect(trainRow).not.toBeNull()
    expect(within(trainRow as HTMLElement).getByText("训练集")).toBeInTheDocument()

    await user.click(valTab)

    expect(valTab).toHaveAttribute("aria-selected", "true")
    expect(within(dialog).getByText("val_attr")).toBeInTheDocument()
    expect(within(dialog).queryByText("all_attr")).not.toBeInTheDocument()
    expect(within(dialog).getByText("1 个样本")).toBeInTheDocument()
    expect(api.splitMembers).toHaveBeenCalledWith(splitId, "val", 1, "", expect.anything())
    await waitFor(() => expect(within(dialog).queryByText("train.pkl")).not.toBeInTheDocument())
    const valRow = within(dialog).getByText("val.pkl").closest("tr")
    expect(valRow).not.toBeNull()
    expect(within(valRow as HTMLElement).getByText("验证集")).toBeInTheDocument()

    await user.click(allTab)

    expect(api.splitMembers).toHaveBeenCalledWith(splitId, undefined, 1, "", expect.anything())
    expect(await within(dialog).findByText("train.pkl")).toBeInTheDocument()
    expect(within(dialog).getByText("test.pkl")).toBeInTheDocument()
    expect(within(dialog).getByText("all_attr")).toBeInTheDocument()
  })

  it("keeps the member partition buttons bound to the statistics scope", async () => {
    const user = userEvent.setup()
    renderDialog()

    const dialog = await screen.findByRole("dialog")
    await user.click(await within(dialog).findByRole("button", { name: "查看电池成员" }))
    await user.click(await within(dialog).findByRole("button", { name: /^测试集/ }))

    expect(within(dialog).getByRole("tab", { name: /测试集/ })).toHaveAttribute("aria-selected", "true")
    expect(within(dialog).getByText("test_attr")).toBeInTheDocument()
    expect(api.splitMembers).toHaveBeenCalledWith(splitId, "test", 1, "", expect.anything())
  })

  it("lists the logical datasets a merged dataset came from", async () => {
    vi.mocked(api.split).mockResolvedValue({
      ...split,
      merged_from: [
        { id: "source-a", version: 2, name: "CALCE 训练集 A" },
        { id: "source-b", version: 1, name: "CALCE 训练集 B" },
      ],
    })
    renderDialog()

    const dialog = await screen.findByRole("dialog")
    expect(await within(dialog).findByText("合并来源")).toBeInTheDocument()
    expect(within(dialog).getByText("CALCE 训练集 A v2 + CALCE 训练集 B v1")).toBeInTheDocument()
  })
})
