import { describe, expect, it } from "vitest"
import { metadataValue, selectionItemCount } from "../src/features/data-workbench/model"

describe("data workbench model helpers", () => {
  it("counts whole-folder selections net of exclusions and formats metadata values", () => {
    expect(selectionItemCount({ include_all: true, excluded_battery_ids: ["a"] }, 10)).toBe(9)
    expect(selectionItemCount({ include_all: false, battery_ids: ["a", "b"] }, 10)).toBe(2)
    expect(selectionItemCount({ include_all: true, excluded_battery_ids: [] }, 0)).toBe(0)
    expect(metadataValue(1.1, "Ah")).toBe("1.1 Ah")
    expect(metadataValue(undefined, "Ah")).toBe("—")
  })
})
