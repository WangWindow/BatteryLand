import { describe, expect, it } from "vitest"
import type { Validation } from "../src/api/types"
import { experimentWritePayload, validationPayload } from "../src/features/experiment-editor/requests"
import { readEnvelope } from "../src/features/experiment-editor/schema-model"

const computed = [
  "batteryland:",
  "  name: 联邦实验",
  "  split:",
  "    id: split-1",
  "    version: 3",
  "  federated:",
  "    method: random",
  "    client_count: 2",
  "    seed: 42",
  "task:",
  "  type: BatteryLifeFederated",
].join("\n")

const legacy = [
  "batteryland:",
  "  name: 旧联邦实验",
  "  federated_split: fed-1",
  "task:",
  "  type: BatteryLifeFederated",
].join("\n")

const result = {
  valid: true,
  config: {},
  split: {},
  split_text: '{"dataset":"CALCE"}',
  split_id: null,
  split_version: null,
  receipt: { execution_supported: true },
  execution_supported: true,
  limitations: [],
} as unknown as Validation

describe("computed federated requests", () => {
  it("sends the base split and omits federated_split_id", () => {
    const envelope = readEnvelope(computed)
    const validation = validationPayload(envelope, computed)
    expect(validation).toEqual({
      config_text: computed,
      split_id: "split-1",
      split_version: 3,
      checkpoint_id: null,
    })
    expect(Object.hasOwn(validation, "federated_split_id")).toBe(false)

    const write = experimentWritePayload(envelope, computed, result)
    expect(write).toMatchObject({
      name: "联邦实验",
      split_id: "split-1",
      split_version: 3,
      config_text: computed,
      split_text: '{"dataset":"CALCE"}',
    })
    expect(Object.hasOwn(write, "federated_split_id")).toBe(false)
  })

  it("wins over a legacy key when both are present", () => {
    const both = computed.replace("task:", "  federated_split: fed-1\ntask:")
    const envelope = readEnvelope(both)
    const validation = validationPayload(envelope, both)
    expect(validation.split_id).toBe("split-1")
    expect(validation.split_version).toBe(3)
    expect(Object.hasOwn(validation, "federated_split_id")).toBe(false)
  })
})

describe("legacy federated requests", () => {
  it("sends federated_split_id and no split fields", () => {
    const envelope = readEnvelope(legacy)
    const validation = validationPayload(envelope, legacy)
    expect(validation).toEqual({
      config_text: legacy,
      federated_split_id: "fed-1",
      checkpoint_id: null,
    })
    expect(Object.hasOwn(validation, "split_id")).toBe(false)

    const write = experimentWritePayload(envelope, legacy, result)
    expect(write).toMatchObject({
      name: "旧联邦实验",
      federated_split_id: "fed-1",
      config_text: legacy,
    })
    expect(Object.hasOwn(write, "split_id")).toBe(false)
  })
})
