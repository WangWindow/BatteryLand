import { describe, expect, it } from "vitest"
import { matchCompletion } from "../src/features/experiment-editor/completion-items"
import {
  yamlCompletionRangeAt,
  yamlOutline,
  yamlPathAt,
  yamlPathPosition,
  yamlScalarRangeAt,
} from "../src/features/experiment-editor/yaml-context"

const catalog = {
  components: [],
  tasks: [
    {
      type: "BatteryLifeRun",
      kind: "train" as const,
      requires_checkpoint: false,
      evaluation_only: false,
      schema: {},
    },
    {
      type: "BatteryLifeFinetune",
      kind: "finetune" as const,
      requires_checkpoint: true,
      evaluation_only: false,
      schema: {},
    },
  ],
  datasetNames: [],
}

describe("yaml cursor context", () => {
  it("resolves nested keys at a cursor in a scalar", () => {
    const text = "batteryland:\n  split:\n    id: split-a\n"
    const cursor = text.indexOf("split-a") + 3
    expect(yamlPathAt(text, cursor)).toEqual(["batteryland", "split", "id"])
    expect(yamlPathPosition(text, ["batteryland", "split", "id"])).toBe(text.indexOf("    id") + 4)
  })

  it("lists top-level and mate/task keys with jump positions, and stays calm on invalid YAML", () => {
    const text = [
      "batteryland:",
      "  name: CALCE",
      "mate:",
      "  seed: 42",
      "  device: auto",
      "task:",
      "  type: BatteryLifeRun",
      "  params:",
      "    epochs: 5",
      "model:",
      "  type: CPMLP",
    ].join("\n")
    const outline = yamlOutline(text)
    expect(outline.map((item) => item.path)).toEqual([
      ["batteryland"],
      ["mate"],
      ["mate", "seed"],
      ["mate", "device"],
      ["task"],
      ["task", "type"],
      ["task", "params"],
      ["model"],
    ])
    expect(outline.find((item) => item.path.join(".") === "mate.seed")?.position).toBe(
      yamlPathPosition(text, ["mate", "seed"]),
    )
    expect(yamlOutline("model: [")).toEqual([])
    expect(yamlOutline("")).toEqual([])
  })

  it("replaces the whole scalar when the cursor is in the middle and keeps comments", () => {
    const text = "task:\n  type: BatteryLifeRun # keep this note\n  params: {}\n"
    const cursor = text.indexOf("Life")
    const match = matchCompletion(text.slice(0, cursor), catalog)
    expect(match?.options.map((option) => option.label)).toContain("BatteryLifeFinetune")
    const option = match?.options.find((item) => item.label === "BatteryLifeFinetune")
    expect(option).toBeDefined()
    const range = yamlCompletionRangeAt(text, cursor, match?.prefixLength ?? 0, false)
    expect(range).toEqual({
      from: text.indexOf("BatteryLifeRun"),
      to: text.indexOf("BatteryLifeRun") + "BatteryLifeRun".length,
    })
    const updated = `${text.slice(0, range.from)}${option?.label}${text.slice(range.to)}`
    expect(updated).toBe("task:\n  type: BatteryLifeFinetune # keep this note\n  params: {}\n")
  })

  it("handles empty values and partial tokens at the end without consuming the next line", () => {
    const empty = "task:\n  type: \n  params: {}\n"
    const emptyRange = yamlScalarRangeAt(empty, empty.indexOf("  type: ") + "  type: ".length)
    expect(emptyRange?.from).toBe(emptyRange?.to)
    const partial = "task:\n  type: BatteryLifeR\n  params: {}\n"
    const cursor = partial.indexOf("BatteryLifeR") + "BatteryLife".length
    const match = matchCompletion(partial.slice(0, cursor), catalog)
    const partialRange = yamlCompletionRangeAt(partial, cursor, match?.prefixLength ?? 0, false)
    expect(partial.slice(partialRange.from, partialRange.to)).toBe("BatteryLifeR")
    const inserted = `${partial.slice(0, partialRange.from)}BatteryLifeFinetune${partial.slice(partialRange.to)}`
    expect(inserted).toBe("task:\n  type: BatteryLifeFinetune\n  params: {}\n")
  })

  it("does not treat a key name as its value", () => {
    const text = "task:\n  type: BatteryLifeRun\n"
    const cursor = text.indexOf("type") + 2
    expect(yamlScalarRangeAt(text, cursor)).toBeNull()
    const range = yamlCompletionRangeAt(text, cursor, 2, true)
    expect(text.slice(range.from, range.to)).toBe("type")
  })
})
