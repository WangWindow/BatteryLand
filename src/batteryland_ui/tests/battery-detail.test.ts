import { describe, expect, it } from "vitest"
import type { CycleSample } from "../src/api/client"
import {
  type CycleRow,
  capacityPoints,
  capacityValue,
  cycleRows,
  exactRecorded,
  metadataText,
  nearestRecorded,
  protocolStages,
  protocolStageText,
  recordedCycles,
  samplePoints,
  selectEvenly,
  trajectoryDomain,
} from "../src/components/battery-detail/model"

function row(number: number, discharge: number | null = number): CycleRow {
  return { number, discharge, charge: null }
}

function sample(overrides: Partial<CycleSample> = {}): CycleSample {
  return {
    index: 0,
    number: 1,
    point_count: 4,
    sample_indices: [0, 1, 2, 3],
    duration_min: 2,
    time_unit: "min",
    points: [
      [0, 3.1, 1, 0.1, 0, null],
      [0.5, 3.2, 1, 0.2, 0, null],
      [1, null, 1, 0.3, 0, null],
      [1.5, 3.4, 1, 0.4, 0.1, null],
    ],
    content_sha256: "sha256",
    features: {
      basis: "all_original_samples",
      voltage_valid_points: 4,
      voltage_min_V: 3.1,
      voltage_max_V: 3.4,
      voltage_span_V: 0.3,
      current_valid_points: 4,
      current_abs_peak_A: 1,
      temperature_valid_points: 4,
      temperature_min_C: 25,
      temperature_max_C: 25.3,
      temperature_span_C: 0.3,
      discharge_capacity_valid_points: 4,
      max_discharge_capacity_Ah: 0.4,
      charge_capacity_valid_points: 4,
      max_charge_capacity_Ah: 0.4,
    },
    ...overrides,
  }
}

describe("trajectory windows", () => {
  it("keeps all detailed cycles in the full view", () => {
    expect(trajectoryDomain("all", { early: 100, last: 2308, label: null })).toEqual([0, 2308])
  })

  it("extends the full domain to include an EOL marker past the last cycle", () => {
    const [start, end] = trajectoryDomain("all", { early: 100, last: 2308, label: 2377 })
    expect(start).toBe(0)
    expect(end).toBeCloseTo(2424.54, 5)
  })

  it("uses the fixed early window", () => {
    expect(trajectoryDomain("early", { early: 100, last: 2308, label: 2377 })).toEqual([0, 100])
  })

  it("centres the EOL window and clamps it at zero", () => {
    expect(trajectoryDomain("eol", { early: 100, last: 2308, label: 2377 })).toEqual([2177, 2577])
    expect(trajectoryDomain("eol", { early: 100, last: 100, label: 50 })).toEqual([0, 250])
  })

  it("falls back to the full view when EOL is unavailable", () => {
    expect(trajectoryDomain("eol", { early: 100, last: 500, label: null })).toEqual([0, 500])
  })

  it("considers a comparison EOL marker when sizing the full view", () => {
    const [, end] = trajectoryDomain("all", {
      early: 100,
      last: 100,
      label: null,
      compareLast: 90,
      compareLabel: 300,
    })
    expect(end).toBeCloseTo(306, 5)
  })
})

describe("capacity conversion", () => {
  it("converts to relative capacity using the first valid discharge", () => {
    expect(capacityValue(2, "relative", 4)).toBe(50)
    expect(capacityValue(1.191431172222223 / 2, "relative", 1.191431172222223)).toBeCloseTo(50, 8)
  })

  it("keeps absolute capacity independent of the baseline", () => {
    expect(capacityValue(2, "absolute", null)).toBe(2)
  })

  it("returns no relative point when the baseline is missing or zero", () => {
    expect(capacityValue(2, "relative", null)).toBeNull()
    expect(capacityValue(2, "relative", 0)).toBeNull()
    expect(capacityValue(null, "relative", 4)).toBeNull()
  })

  it("filters missing and non-finite trajectory points", () => {
    const rows = [row(1, 2), row(2, null), row(3, Number.NaN), row(4, 5)]
    expect(capacityPoints(rows, "absolute", null)).toEqual([
      [1, 2],
      [4, 5],
    ])
    expect(capacityPoints(rows, "relative", 2)).toEqual([
      [1, 100],
      [4, 250],
    ])
  })
})

describe("cycle index mapping", () => {
  it("sorts, de-duplicates and filters recorded integer cycles", () => {
    const rows = [row(3), row(1), row(2), row(2), row(7.5), row(-1)]
    expect(recordedCycles(rows)).toEqual([
      { number: 1, index: 1 },
      { number: 2, index: 2 },
      { number: 3, index: 0 },
    ])
  })

  it("limits recorded cycles to an inclusive range", () => {
    const rows = [row(1), row(2), row(3), row(4)]
    expect(recordedCycles(rows, 2, 3)).toEqual([
      { number: 2, index: 1 },
      { number: 3, index: 2 },
    ])
  })

  it("finds exact and nearest recorded cycles", () => {
    const rows = [row(1), row(5), row(9)]
    expect(exactRecorded(rows, 5)).toEqual({ number: 5, index: 1 })
    expect(exactRecorded(rows, 6)).toBeNull()
    expect(nearestRecorded(rows, 7)).toEqual({ number: 5, index: 1 })
    expect(nearestRecorded(rows, 100)).toEqual({ number: 9, index: 2 })
    expect(nearestRecorded([], 3)).toBeNull()
  })

  it("selects evenly spread, unique cycles including both endpoints", () => {
    const items = Array.from({ length: 10 }, (_, index) => ({ number: index + 1 }))
    const selected = selectEvenly(items, 4)
    expect(selected).toEqual([{ number: 1 }, { number: 4 }, { number: 7 }, { number: 10 }])
    expect(selectEvenly(items, 20)).toEqual(items)
    expect(selectEvenly(items, 1)).toEqual([{ number: 1 }])
    expect(selectEvenly([], 4)).toEqual([])
  })

  it("maps decimated sample points to minutes or original sample numbers", () => {
    const data = sample()
    expect(samplePoints(data, 1)).toEqual([
      [0, 3.1],
      [0.5, 3.2],
      [1.5, 3.4],
    ])
    expect(samplePoints(data, 1, true)).toEqual([
      [0, 3.1],
      [1, 3.2],
      [3, 3.4],
    ])
    expect(samplePoints(data, 4)).toEqual([
      [0, 0],
      [0.5, 0],
      [1, 0],
      [1.5, 0.1],
    ])
  })
})

describe("cycle decoding from the cycle page", () => {
  it("maps parallel arrays into rows and keeps missing capacities", () => {
    expect(
      cycleRows({
        battery_id: "battery",
        start: 0,
        end: 3,
        total: 3,
        number: [1, 2, 3],
        discharge_ah: [1.1, null, 1.0],
        charge_ah: [1.2, 1.1, null],
      }),
    ).toEqual([
      { number: 1, discharge: 1.1, charge: 1.2 },
      { number: 2, discharge: null, charge: 1.1 },
      { number: 3, discharge: 1, charge: null },
    ])
    expect(cycleRows(undefined)).toEqual([])
  })
})

describe("protocol rendering", () => {
  it("recovers stages from stringified catalog dictionaries", () => {
    const parsed = protocolStages([
      "{'rate_in_C': 8.0, 'current_in_A': None, 'voltage_in_V': None, 'start_soc': 0.0, 'end_soc': 1.0}",
    ])
    expect(parsed.kind).toBe("stages")
    if (parsed.kind !== "stages") return
    expect(protocolStageText(parsed.stages[0])).toBe("倍率 8 C、起始 SOC 0、结束 SOC 1")
  })

  it("renders object stages with the legacy labels and units", () => {
    expect(
      protocolStageText({
        rate_in_C: 1,
        current_in_A: 2.5,
        start_voltage_in_V: 3.6,
        end_soc: 0.8,
      }),
    ).toBe("倍率 1 C、电流 2.5 A、起始电压 3.6 V、结束 SOC 0.8")
  })

  it("marks missing and malformed protocols", () => {
    expect(protocolStages(null).kind).toBe("missing")
    expect(protocolStages([]).kind).toBe("missing")
    expect(protocolStages({ rate: 1 }).kind).toBe("invalid")
    expect(protocolStageText("not-an-object")).toBe("结构待核对")
    expect(protocolStageText({})).toBe("控制字段未提供")
  })
})

describe("metadata text", () => {
  it("prints SOC intervals as JSON and treats blank values as missing", () => {
    expect(metadataText("SOC_interval", [0, 1])).toBe("[0,1]")
    expect(metadataText("SOC_interval", null)).toBe("未提供")
    expect(metadataText("electrolyte_material", "  ")).toBe("未提供")
    expect(metadataText("electrolyte_material", "—")).toBe("未提供")
  })

  it("uses compact significant digits for tiny capacities", () => {
    expect(metadataText("nominal_capacity_in_Ah", 0.00020809079)).toBe("0.000208")
    expect(metadataText("nominal_capacity_in_Ah", 1.19143117)).toBe("1.191")
  })
})
