import { describe, expect, it } from "vitest"
import {
  cursorContext,
  findPathEntry,
  findPathPosition,
  keyRangeAt,
  lineStartForNumber,
  scalarRangeAt,
  topLevelTargets,
} from "../src/features/experiment-editor/yaml-context"

describe("yaml cursor context", () => {
  it("resolves nested mapping paths at a cursor", () => {
    const text = "batteryland:\n  split:\n    id: split-a\n"
    const cursor = text.indexOf("split-a") + 3
    expect(cursorContext(text, cursor).path).toEqual(["batteryland", "split", "id"])
    expect(findPathPosition(text, ["batteryland", "split", "id"])).toBe(text.indexOf("    id") + 4)
  })

  it("includes list indexes for component entries", () => {
    const text = [
      "optimizers:",
      "  - type: adam",
      "    name: optimizer",
      "    params:",
      "      lr: 0.1",
      "  - type: sgd",
      "    params:",
      "      momentum: 0.9",
      "",
    ].join("\n")
    const first = text.indexOf("0.1") + 1
    expect(cursorContext(text, first).path).toEqual(["optimizers", 0, "params", "lr"])
    const second = text.indexOf("0.9") + 1
    expect(cursorContext(text, second).path).toEqual(["optimizers", 1, "params", "momentum"])
  })

  it("distinguishes a key token from its value and replaces the whole scalar", () => {
    const text = "task:\n  type: BatteryLifeRun # keep\n  params: {}\n"
    const keyCursor = text.indexOf("type") + 1
    expect(keyRangeAt(text, keyCursor)).toEqual({
      from: text.indexOf("type"),
      to: text.indexOf("type") + 4,
    })
    expect(scalarRangeAt(text, keyCursor)).toBeNull()

    const valueCursor = text.indexOf("Life")
    expect(scalarRangeAt(text, valueCursor)).toEqual({
      from: text.indexOf("BatteryLifeRun"),
      to: text.indexOf("BatteryLifeRun") + "BatteryLifeRun".length,
    })
  })

  it("treats an empty value as an insertion point that does not consume the next line", () => {
    const text = "task:\n  type: \n  params: {}\n"
    const cursor = text.indexOf("  type: ") + "  type: ".length
    expect(scalarRangeAt(text, cursor)).toEqual({ from: cursor, to: cursor })
  })

  it("lists root keys with jump positions and finds a block's end", () => {
    const text = [
      "batteryland:",
      "  name: CALCE",
      "  split:",
      "    id: split-a",
      "mate:",
      "  seed: 42",
      "task:",
      "  type: BatteryLifeRun",
      "",
    ].join("\n")
    expect(topLevelTargets(text).map((item) => item.key)).toEqual(["batteryland", "mate", "task"])
    expect(findPathEntry(text, ["batteryland", "split"])?.blockEnd).toBe(text.indexOf("mate:"))
    expect(findPathPosition(text, ["mate", "seed"])).toBe(text.indexOf("  seed") + 2)
  })

  it("tracks a newly typed partial key without inventing one", () => {
    const text = "batteryland:\n  name: x\n  spl"
    const cursor = text.length
    const context = cursorContext(text, cursor)
    expect(context.atKey).toBe(true)
    expect(context.parentPath).toEqual(["batteryland"])
    expect(context.path).toEqual(["batteryland"])
  })

  it("converts a one-based line number to an offset", () => {
    const text = "a:\n  b: 1\nc: 2\n"
    expect(lineStartForNumber(text, 1)).toBe(0)
    expect(lineStartForNumber(text, 2)).toBe(text.indexOf("  b"))
    expect(lineStartForNumber(text, 99)).toBe(text.length)
  })
})
