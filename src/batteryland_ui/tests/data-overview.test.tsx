import { describe, expect, it } from "vitest"
import {
  buildSankey,
  type ClassificationRow,
  catalogCsv,
  EMPTY_FILTERS,
  filterCells,
  filterChips,
  matchesFilters,
  optionValues,
  removeFilter,
  setFieldFilter,
  setLabelFilter,
  setSearchFilter,
  sortCells,
  summarizeCells,
  trendsCompareHref,
  uniqueCells,
} from "../src/features/data-overview/model"
import {
  labelRanks,
  TRAJECTORY_SAMPLE_LIMIT,
  trajectoryColor,
  trajectoryGroupValue,
  trajectoryIssueReason,
  trajectorySampleCells,
  trajectorySeriesData,
} from "../src/features/data-overview/trajectory"

const categories: ClassificationRow["categories"] = {
  form_factor: "圆柱 18650",
  cathode: "NCA",
  anode: "石墨",
  capacity_band: "3～<10 Ah",
  charge_protocol: "1 阶段",
  charge_control_kind: "倍率",
  discharge_protocol: "1 阶段",
  discharge_control_kind: "倍率",
  soc: "0～100%",
}

const protocol: ClassificationRow["protocol"] = {
  charge: {
    stage_count: 1,
    stages_with_numeric_control: 1,
    control_kinds: ["rate_in_C"],
    stages_without_numeric_control: [],
    soc_outside_0_1: [],
  },
  discharge: {
    stage_count: 1,
    stages_with_numeric_control: 1,
    control_kinds: ["rate_in_C"],
    stages_without_numeric_control: [],
    soc_outside_0_1: [],
  },
}

function makeRow(patch: Partial<ClassificationRow> = {}): ClassificationRow {
  return {
    battery_id: "battery-1",
    source_id: "source-1",
    source_name: "UL_PUR",
    file_name: "UL-PUR-cell-1.pkl",
    content_sha256: "hash-1",
    is_duplicate: false,
    label: 100,
    cycle_count: 120,
    cycle_max: 120,
    first_discharge_ah: 3,
    nominal_window_ah: 3.4,
    nominal_capacity_ah: 3.4,
    label_beyond_detail: false,
    charge_rate_in_c: 1,
    discharge_rate_in_c: 1,
    protocol,
    flags: [],
    integrity_issues: 0,
    valid_discharge_points: 120,
    ...patch,
    categories: { ...categories, ...patch.categories },
  }
}

function trajectory(points: { cycle: (number | null)[]; relative: (number | null)[] }) {
  return {
    battery_id: "battery-1",
    source_id: "source-1",
    file_name: "UL-PUR-cell-1.pkl",
    label: 100,
    content_sha256: "hash-1",
    metadata: {},
    points,
    status: "ready",
    reason: null,
  }
}

describe("unique cells", () => {
  it("keeps one row per content digest and skips rows marked as duplicates", () => {
    const first = makeRow()
    const marked = makeRow({ battery_id: "battery-2", is_duplicate: true })
    const unmarkedCopy = makeRow({ battery_id: "battery-3" })
    const other = makeRow({ battery_id: "battery-4", content_sha256: "hash-2" })
    expect(uniqueCells([first, marked, unmarkedCopy, other]).map((row) => row.battery_id)).toEqual([
      "battery-1",
      "battery-4",
    ])
  })
})

describe("composition graph", () => {
  it("counts each distinct file once on nodes and links", () => {
    const duplicate = makeRow({
      battery_id: "battery-2",
      content_sha256: "hash-2",
      is_duplicate: true,
      source_name: "UL_PUR",
      categories: { ...categories, cathode: "NCA" },
    })
    const calce = makeRow({
      battery_id: "battery-3",
      source_id: "source-2",
      source_name: "CALCE",
      file_name: "CALCE-cell.pkl",
      content_sha256: "hash-3",
      categories: { ...categories, cathode: "LFP" },
    })
    const graph = buildSankey([makeRow(), duplicate, calce], ["source", "cathode"])
    const nodes = graph.nodes.map((node) => [node.dimension, node.displayName, node.value])
    expect(nodes).toContainEqual(["source", "UL_PUR", 1])
    expect(nodes).toContainEqual(["source", "CALCE", 1])
    expect(nodes).toContainEqual(["cathode", "NCA", 1])
    expect(graph.links.map((link) => [link.left.value, link.right.value, link.value])).toEqual(
      expect.arrayContaining([
        ["UL_PUR", "NCA", 1],
        ["CALCE", "LFP", 1],
      ]),
    )
    expect(graph.links).toHaveLength(2)
  })

  it("keeps same-named values in separate columns", () => {
    const graph = buildSankey([makeRow()], ["source", "cathode", "anode"])
    expect(new Set(graph.nodes.map((node) => node.name)).size).toBe(graph.nodes.length)
    expect(graph.nodes.filter((node) => node.depth === 0)).toHaveLength(1)
    expect(graph.nodes.filter((node) => node.depth === 1)).toHaveLength(1)
  })
})

describe("filters", () => {
  const nca = makeRow()
  const lfp = makeRow({
    battery_id: "battery-2",
    file_name: "CALCE-cell.pkl",
    content_sha256: "hash-2",
    source_name: "CALCE",
    label: null,
    categories: { ...categories, cathode: "LFP" },
  })
  const beyond = makeRow({
    battery_id: "battery-3",
    content_sha256: "hash-3",
    label: 400,
    label_beyond_detail: true,
    categories: { ...categories, form_factor: "软包" },
  })
  const rows = [nca, lfp, beyond]

  it("matches category, source, label mode and search", () => {
    expect(filterCells(rows, setFieldFilter(EMPTY_FILTERS, "cathode", "LFP"))).toEqual([lfp])
    expect(filterCells(rows, setFieldFilter(EMPTY_FILTERS, "source", "UL_PUR"))).toHaveLength(2)
    expect(filterCells(rows, setLabelFilter(EMPTY_FILTERS, "without"))).toEqual([lfp])
    expect(filterCells(rows, setLabelFilter(EMPTY_FILTERS, "beyond"))).toEqual([beyond])
    expect(filterCells(rows, setSearchFilter(EMPTY_FILTERS, "calce-cell"))).toEqual([lfp])
  })

  it("combines filters and exposes chips that can be removed", () => {
    const filters = setSearchFilter(
      setLabelFilter(setFieldFilter(EMPTY_FILTERS, "form_factor", "软包"), "beyond"),
      "ul_pur",
    )
    expect(matchesFilters(beyond, filters)).toBe(true)
    expect(matchesFilters(nca, filters)).toBe(false)
    const chips = filterChips(filters)
    expect(chips.map((chip) => chip.label)).toEqual(["电池形态", "寿命标签", "搜索编号"])
    expect(filterChips(removeFilter(filters, "form_factor"))).toHaveLength(2)
  })

  it("orders capacity bands with the legacy scale", () => {
    const values = optionValues(
      [
        makeRow({ categories: { ...categories, capacity_band: "未提供" } }),
        makeRow({ battery_id: "b", categories: { ...categories, capacity_band: "3～<10 Ah" } }),
        makeRow({ battery_id: "c", categories: { ...categories, capacity_band: "<0.5 Ah" } }),
        makeRow({ battery_id: "d", categories: { ...categories, capacity_band: "0.5～<1.5 Ah" } }),
      ],
      "capacity_band",
    )
    expect(values).toEqual(["<0.5 Ah", "0.5～<1.5 Ah", "3～<10 Ah", "未提供"])
  })
})

describe("summary and sorting", () => {
  const rows = [
    makeRow(),
    makeRow({
      battery_id: "b",
      source_name: "CALCE",
      label: null,
      content_sha256: "h2",
    }),
    makeRow({
      battery_id: "c",
      label: 30,
      label_beyond_detail: true,
      content_sha256: "h3",
    }),
  ]

  it("counts cells, sources, labels and labels beyond the detailed records", () => {
    expect(summarizeCells(rows)).toEqual({ cells: 3, sources: 2, labeled: 2, beyond: 1 })
  })

  it("sorts by label with unlabeled rows last and by cycle count", () => {
    expect(sortCells(rows, "eol-asc").map((row) => row.battery_id)).toEqual(["c", "battery-1", "b"])
    expect(sortCells(rows, "eol-desc").map((row) => row.battery_id)).toEqual(["battery-1", "c", "b"])
    expect(
      sortCells(
        [
          makeRow({ battery_id: "few", cycle_count: 10 }),
          makeRow({ battery_id: "many", cycle_count: 300, content_sha256: "h4" }),
        ],
        "cycles-desc",
      )[0].battery_id,
    ).toBe("many")
  })
})

describe("catalog CSV", () => {
  it("keeps the BOM, Chinese headers, boolean labels and formula guard", () => {
    const text = catalogCsv([makeRow({ file_name: "=SUM(A1)", label_beyond_detail: true, label: 500 })])
    expect(text.charCodeAt(0)).toBe(0xfeff)
    expect(text).toContain('"数据来源"')
    expect(text).toContain('"标签超出详细曲线"')
    expect(text).toContain('"是"')
    expect(text).toContain(`"'=SUM(A1)"`)
    expect(text.endsWith("\r\n")).toBe(true)
  })
})

describe("compare basket", () => {
  it("builds the trends route with one repeatable battery parameter per cell", () => {
    expect(trendsCompareHref([])).toBe("/data/trends")
    expect(trendsCompareHref([{ batteryId: "battery-1" }, { batteryId: "battery with space" }])).toBe(
      "/data/trends?battery=battery-1&battery=battery%20with%20space",
    )
  })
})

describe("trajectory sampling", () => {
  it("keeps only drawable cells when the filter fits under the cap", () => {
    const rows = [
      makeRow({ battery_id: "a", content_sha256: "a", valid_discharge_points: 3 }),
      makeRow({ battery_id: "b", content_sha256: "b", valid_discharge_points: 0 }),
      makeRow({ battery_id: "c", content_sha256: "c", valid_discharge_points: 1 }),
    ]
    expect(trajectorySampleCells(rows, 300).map((row) => row.battery_id)).toEqual(["a", "c"])
  })

  it("strides over the catalogue order and keeps rare sources in the cap", () => {
    const rows = Array.from({ length: 900 }, (_, index) =>
      makeRow({
        battery_id: `b-${index}`,
        content_sha256: `hash-${index}`,
        source_id: index === 450 ? "rare" : `source-${Math.floor(index / 120)}`,
        source_name: index === 450 ? "稀有来源" : `来源 ${Math.floor(index / 120)}`,
        valid_discharge_points: index % 11 === 0 ? 0 : 20,
      }),
    )
    const sample = trajectorySampleCells(rows, 300)
    expect(sample).toHaveLength(TRAJECTORY_SAMPLE_LIMIT)
    expect(sample.every((row) => row.valid_discharge_points > 0)).toBe(true)
    expect(sample.some((row) => row.source_id === "rare")).toBe(true)
    expect(new Set(sample.map((row) => row.source_id)).size).toBe(9)
    const positions = sample.map((row) => Number(row.battery_id.replace("b-", "")))
    expect(positions[0]).toBeLessThan(20)
    expect(positions[positions.length - 1]).toBeGreaterThan(880)
  })
})

describe("trajectory helpers", () => {
  it("splits invalid points and clips to the requested cycle", () => {
    const points = {
      cycle: [1, 2, 3, 4],
      relative: [100, null, 98, 97],
    }
    expect(trajectorySeriesData(points, null)).toEqual([[1, 100], null, [3, 98], [4, 97]])
    expect(trajectorySeriesData(points, 2)).toEqual([[1, 100]])
  })

  it("ranks labels inside each source and colours groups by hue", () => {
    const ranks = labelRanks([
      makeRow({ battery_id: "short", label: 100, source_id: "s1" }),
      makeRow({ battery_id: "long", label: 300, source_id: "s1" }),
      makeRow({ battery_id: "unlabeled", label: null, source_id: "s1" }),
    ])
    expect(ranks.get("short")).toBe(0)
    expect(ranks.get("long")).toBe(1)
    expect(ranks.has("unlabeled")).toBe(false)
    expect(trajectoryColor(undefined, 0)).toBe("hsl(190 62% 48%)")
    expect(trajectoryColor(0, 0)).toBe("hsl(190 62% 61%)")
    expect(trajectoryColor(1, 0)).toBe("hsl(190 62% 36%)")
    expect(trajectoryColor(0.5, 1)).toBe("hsl(25 62% 48.5%)")
  })

  it("groups by the chosen attribute and reports why a curve is absent", () => {
    expect(trajectoryGroupValue(makeRow(), "source")).toBe("UL_PUR")
    expect(trajectoryGroupValue(makeRow(), "cathode")).toBe("NCA")
    expect(trajectoryIssueReason(undefined)).toBe("尚未生成轨迹")
    expect(trajectoryIssueReason({ ...trajectory({ cycle: [], relative: [] }) })).toBe("没有有效容量点")
    expect(trajectoryIssueReason(trajectory({ cycle: [1], relative: [100] }))).toBeNull()
    expect(
      trajectoryIssueReason({
        ...trajectory({ cycle: [], relative: [] }),
        status: "queued",
      }),
    ).toBe("分析已排队")
  })
})
