import { describe, expect, it } from "vitest"
import type { Validation } from "../src/api/types"
import { currentValidation, validationFingerprint } from "../src/lib/validation"

const validation = { valid: true, execution_supported: true } as Validation

describe("validation fingerprints", () => {
  it("changes when the config text, split, split version, or checkpoint changes", () => {
    const base = validationFingerprint("config", "split", 1, "checkpoint-a")

    expect(validationFingerprint("config", "split", 1, "checkpoint-a")).toBe(base)
    expect(validationFingerprint("config changed", "split", 1, "checkpoint-a")).not.toBe(base)
    expect(validationFingerprint("config", "other-split", 1, "checkpoint-a")).not.toBe(base)
    expect(validationFingerprint("config", "split", 2, "checkpoint-a")).not.toBe(base)
    expect(validationFingerprint("config", "split", 1, "checkpoint-b")).not.toBe(base)
  })

  it("rejects a stale success response after the edited state changes", () => {
    const current = validationFingerprint("config-v2", "split", 1)
    const state = { validation, fingerprint: validationFingerprint("config-v1", "split", 1) }

    expect(currentValidation(state, current)).toBeNull()
    expect(currentValidation(state, state.fingerprint)).toBe(validation)
  })
})
