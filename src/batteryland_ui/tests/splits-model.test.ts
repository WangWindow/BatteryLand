import { describe, expect, it } from "vitest"
import type { Schema } from "../src/api/types"
import { providerPartitionMembers, uniqueIssues } from "../src/features/splits/model"

describe("split model helpers", () => {
  it("deduplicates import issues and reads provider partition members", () => {
    const issue: Schema["ImportIssue"] = {
      file_name: "B1.pkl",
      status: "ambiguous",
      candidates: [
        {
          battery_id: "battery-1",
          source_id: "source-1",
          source_name: "CALCE",
          relative_key: "CALCE/B1.pkl",
        },
      ],
    }
    expect(uniqueIssues([issue, { ...issue }])).toHaveLength(1)
    expect(uniqueIssues([issue, { ...issue, status: "missing" }])).toHaveLength(2)
    expect(
      providerPartitionMembers({ provider_split: { train: ["B1.pkl", 7], val: ["B2.pkl"] } }, "train"),
    ).toEqual(["B1.pkl"])
    expect(providerPartitionMembers(null, "train")).toEqual([])
  })
})
