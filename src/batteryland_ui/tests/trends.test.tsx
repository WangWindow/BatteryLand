import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it } from "vitest"
import type { CyclePage } from "../src/api/client"
import type { Schema } from "../src/api/types"
import {
  absolutePoints,
  absoluteToRelative,
  type CandidateFilters,
  candidateFacetOptions,
  candidateRateOptions,
  capacityText,
  chartBounds,
  classificationsForIds,
  EMPTY_FILTERS,
  filterCandidates,
  relativePoints,
  relativeToAbsolute,
  seriesColor,
  shouldPollTrajectories,
  thinSeries,
  uniqueClassifications,
} from "../src/features/trends/model"
import { RecordRanges } from "../src/features/trends/record-ranges"

type Classification = Schema["ClassificationItem"]

function categories(overrides: Partial<Classification["categories"]> = {}): Classification["categories"] {
  return {
    form_factor: "方形",
    cathode: "LCO",
    anode: "石墨",
    capacity_band: "0.5～<1.5 Ah",
    charge_protocol: "1 阶段",
    charge_control_kind: "倍率",
    discharge_protocol: "1 阶段",
    discharge_control_kind: "倍率",
    soc: "0～100%",
    ...overrides,
  }
}

type RowOverrides = Omit<Partial<Classification>, "categories"> & {
  categories?: Partial<Classification["categories"]>
}

function row(id: string, overrides: RowOverrides = {}): Classification {
  const { categories: categoryOverrides, ...rest } = overrides
  return {
    battery_id: id,
    source_id: `source-${id}`,
    source_name: "CALCE",
    file_name: `${id}.pkl`,
    content_sha256: `hash-${id}`,
    is_duplicate: false,
    label: 500,
    cycle_count: 100,
    cycle_max: 120,
    first_discharge_ah: 1.1,
    nominal_window_ah: 1.1,
    nominal_capacity_ah: 1.1,
    label_beyond_detail: false,
    categories: categories(categoryOverrides),
    charge_rate_in_c: null,
    discharge_rate_in_c: null,
    protocol: {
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
    },
    flags: [],
    integrity_issues: 0,
    valid_discharge_points: 100,
    ...rest,
  }
}

function filters(overrides: Partial<CandidateFilters> = {}): CandidateFilters {
  return { ...EMPTY_FILTERS, ...overrides }
}

function cyclePage(number: number[], discharge: (number | null)[]): CyclePage {
  return {
    battery_id: "battery",
    start: 0,
    end: number.length,
    total: number.length,
    number,
    discharge_ah: discharge,
    charge_ah: number.map(() => null),
  }
}

describe("candidate filtering", () => {
  const rows = [
    row("a"),
    row("b", {
      source_name: "UL_PUR",
      source_id: "source-ul",
      file_name: "UL-B.pkl",
      categories: {
        cathode: "NCA",
        form_factor: "圆柱 18650",
        capacity_band: "3～<10 Ah",
        soc: "20～80%",
      },
    }),
    row("c", {
      source_name: "Stanford_1",
      file_name: "Stanford_name.pkl",
      categories: {
        cathode: "NMC / NCM",
        form_factor: "软包",
        capacity_band: "<0.5 Ah",
        charge_protocol: "2 阶段",
        charge_control_kind: "电流",
        discharge_protocol: "2 阶段",
      },
    }),
  ]

  it("combines every attribute and protocol filter", () => {
    expect(
      filterCandidates(
        rows,
        filters({
          source: "Stanford_1",
          cathode: "NMC / NCM",
          formFactor: "软包",
          capacityBand: "<0.5 Ah",
          chargeStage: "2 阶段",
          chargeControl: "电流",
          dischargeStage: "2 阶段",
          soc: "0～100%",
        }),
      ).map((item) => item.battery_id),
    ).toEqual(["c"])
    expect(filterCandidates(rows, filters({ cathode: "LCO" })).map((item) => item.battery_id)).toEqual(["a"])
  })

  it("searches the source and file name case-insensitively", () => {
    expect(filterCandidates(rows, filters({ query: "  ul-b " })).map((item) => item.battery_id)).toEqual([
      "b",
    ])
    expect(filterCandidates(rows, filters({ query: "stanford" })).map((item) => item.battery_id)).toEqual([
      "c",
    ])
    expect(filterCandidates(rows, filters({ query: "missing" }))).toEqual([])
  })

  it("keeps one row per content digest and counts the skipped copies", () => {
    const duplicated = [
      row("a"),
      row("b", { content_sha256: "hash-a", is_duplicate: true }),
      row("c", { content_sha256: "hash-c" }),
      row("d", { content_sha256: "hash-c", is_duplicate: true }),
    ]
    const unique = uniqueClassifications(duplicated)
    expect(unique.rows.map((item) => item.battery_id)).toEqual(["a", "c"])
    expect(unique.skipped).toBe(2)
  })

  it("sorts facet options with Chinese numeric ordering", () => {
    const options = candidateFacetOptions(
      [
        row("a", { categories: { charge_protocol: "10 阶段" } }),
        row("b", { categories: { charge_protocol: "2 阶段" } }),
        row("c", { categories: { charge_protocol: "1 阶段" } }),
      ],
      "chargeStage",
    )
    expect(options).toEqual(["1 阶段", "2 阶段", "10 阶段"])
  })

  it("filters by single-stage charge and discharge rates", () => {
    const rateRows = [
      row("a", { charge_rate_in_c: 8, discharge_rate_in_c: 1 }),
      row("b", { charge_rate_in_c: 0.5, discharge_rate_in_c: 0.5 }),
      row("c", { charge_rate_in_c: null, discharge_rate_in_c: 0.75 }),
      row("d", { charge_rate_in_c: 0, discharge_rate_in_c: Number.NaN }),
    ]

    expect(filterCandidates(rateRows, filters({ chargeRate: "8" })).map((item) => item.battery_id)).toEqual([
      "a",
    ])
    expect(
      filterCandidates(rateRows, filters({ dischargeRate: "0.5" })).map((item) => item.battery_id),
    ).toEqual(["b"])
    expect(filterCandidates(rateRows, filters({ chargeRate: "0.5", dischargeRate: "0.5" }))).toEqual([
      rateRows[1],
    ])
    expect(candidateRateOptions(rateRows, "chargeRate")).toEqual([
      { value: "0.5", label: "0.5 C" },
      { value: "8", label: "8 C" },
    ])
    expect(candidateRateOptions(rateRows, "dischargeRate")).toEqual([
      { value: "0.5", label: "0.5 C" },
      { value: "0.75", label: "0.75 C" },
      { value: "1", label: "1 C" },
    ])
  })
})

describe("URL battery preselection", () => {
  it("resolves IDs in order, skipping unknown and repeated IDs", () => {
    const rows = [row("a"), row("b"), row("c")]
    expect(classificationsForIds(rows, ["c", "missing", "a", "c"]).map((item) => item.battery_id)).toEqual([
      "c",
      "a",
    ])
    expect(classificationsForIds(rows, ["a", "b", "c"], 2).map((item) => item.battery_id)).toEqual(["a", "b"])
    expect(classificationsForIds(rows, [])).toEqual([])
  })
})

describe("series windowing", () => {
  it("cuts relative points at the cycle limit and keeps missing-record gaps", () => {
    const series = {
      cycle: [1, 2, null, 4, 5, 6],
      relative: [100, 99.5, null, 98, 97.5, 96],
    }
    expect(relativePoints(series, 4)).toEqual([
      [1, 100],
      [2, 99.5],
      [2, null],
      [4, 98],
    ])
  })

  it("drops invalid relative values without bridging the gap", () => {
    const series = {
      cycle: [1, 2, 3, 4, -5],
      relative: [100, null, -1, 98, 97],
    }
    expect(relativePoints(series, null)).toEqual([
      [1, 100],
      [1, null],
      [4, 98],
    ])
  })

  it("uses the recorded absolute discharge capacity and limits its cycle range", () => {
    const page = cyclePage([1, 2, 3, 4], [1.1, null, 1.0, 0.9])
    expect(absolutePoints(page, 3)).toEqual([
      [1, 1.1],
      [1, null],
      [3, 1],
    ])
    expect(absolutePoints(page, null)).toHaveLength(4)
    expect(absolutePoints(undefined, null)).toEqual([])
  })

  it("thins long series while keeping endpoints, gaps and peaks", () => {
    const first = Array.from({ length: 80 }, (_, index) => [index + 1, 100 - index * 0.1] as [number, number])
    first[40][1] = 20
    const second = Array.from(
      { length: 80 },
      (_, index) => [index + 100, 90 - index * 0.1] as [number, number],
    )
    const points = [...first, [80, null] as [number, null], ...second]
    const thinned = thinSeries(points, 20)

    expect(thinned[0]).toEqual([1, 100])
    expect(thinned.at(-1)).toEqual(second.at(-1))
    expect(thinned.some((point) => point[1] === null)).toBe(true)
    expect(thinned).toContainEqual([41, 20])
    const valid = thinned.filter((point) => point[1] !== null)
    expect(valid.length).toBeLessThanOrEqual(20)
    expect(thinSeries(points.slice(0, 5), 20)).toEqual(points.slice(0, 5))
  })

  it("computes a padded, non-negative domain from all series", () => {
    const bounds = chartBounds(
      [
        [
          [1, 98],
          [100, 102],
        ],
        [
          [10, 99],
          [200, 101],
        ],
      ],
      150,
      "relative",
    )
    expect(bounds?.xMax).toBe(150)
    expect(bounds?.yMin).toBeLessThan(98)
    expect(bounds?.yMin).toBeGreaterThanOrEqual(0)
    expect(bounds?.yMax).toBeGreaterThan(102)
    expect(chartBounds([[[1, null]]], null, "absolute")).toBeNull()
  })
})

describe("capacity conversion", () => {
  it("converts between relative percent and absolute Ah with the first discharge baseline", () => {
    expect(relativeToAbsolute(50, 2)).toBe(1)
    expect(relativeToAbsolute(97.5, 1.2)).toBeCloseTo(1.17, 10)
    expect(absoluteToRelative(1, 2)).toBe(50)
    expect(absoluteToRelative(1.17, 1.2)).toBeCloseTo(97.5, 10)
  })

  it("returns null without a positive baseline or a finite value", () => {
    expect(relativeToAbsolute(50, null)).toBeNull()
    expect(relativeToAbsolute(50, 0)).toBeNull()
    expect(relativeToAbsolute(null, 2)).toBeNull()
    expect(absoluteToRelative(1, null)).toBeNull()
    expect(absoluteToRelative(Number.NaN, 2)).toBeNull()
  })

  it("formats recorded and missing nominal capacities", () => {
    expect(capacityText(1.1)).toBe("1.1 Ah")
    expect(capacityText("1.15")).toBe("1.15 Ah")
    expect(capacityText(null)).toBe("未提供")
    expect(capacityText("待定")).toBe("待核对：待定")
  })
})

describe("trajectory polling", () => {
  const item = (status: string) => ({ status }) as Schema["TrajectoryItem"]

  it("polls while any battery is queued or running", () => {
    expect(shouldPollTrajectories(undefined)).toBe(false)
    expect(shouldPollTrajectories([])).toBe(false)
    expect(shouldPollTrajectories([item("ready"), item("failed")])).toBe(false)
    expect(shouldPollTrajectories([item("ready"), item("queued")])).toBe(true)
    expect(shouldPollTrajectories([item("running")])).toBe(true)
  })
})

describe("series colours", () => {
  it("uses the token palette first and then stable distinct hues", () => {
    const base = ["#1", "#2", "#3", "#4", "#5"]
    expect(seriesColor(0, base, false)).toBe("#1")
    expect(seriesColor(4, base, false)).toBe("#5")
    expect(seriesColor(5, base, false)).not.toBe(seriesColor(5, base, true))
    expect(seriesColor(5, base, true)).not.toBe(seriesColor(6, base, true))
  })
})

describe("record range table", () => {
  it("shows valid discharge points and keeps the maximum cycle separate", () => {
    const sample = row("range", {
      cycle_count: 800,
      cycle_max: 700,
      valid_discharge_points: 612,
    })
    render(
      <MemoryRouter>
        <RecordRanges selected={[sample]} />
      </MemoryRouter>,
    )

    expect(screen.getByRole("columnheader", { name: "有效容量点" })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "最大 Cycle" })).toBeInTheDocument()
    expect(screen.getByText("612")).toBeInTheDocument()
    expect(screen.getByText("700")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: /查看/ })).toHaveAttribute(
      "href",
      "/battery-detail?battery=range",
    )
  })
})
