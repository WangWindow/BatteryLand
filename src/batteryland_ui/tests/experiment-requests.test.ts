import { describe, expect, it } from "vitest"
import type { Validation } from "../src/api/types"
import { experimentWritePayload, validationPayload } from "../src/features/experiment-editor/requests"
import { readEnvelope } from "../src/features/experiment-editor/schema-model"

const roomSettings = {
  expected_clients: 2,
  rounds: 3,
  local_epochs: 1,
  strategy: { name: "fedavg", parameters: {} },
}

const federated = [
  "batteryland:",
  "  name: 联邦实验",
  "  federated:",
  "    expected_clients: 2",
  "    rounds: 3",
  "    local_epochs: 1",
  "    strategy:",
  "      name: fedavg",
  "      parameters: {}",
  "task:",
  "  type: BatteryLifeFederated",
].join("\n")

const ordinary = [
  "batteryland:",
  "  name: 普通实验",
  "  split:",
  "    id: split-1",
  "    version: 3",
  "task:",
  "  type: BatteryLifeRun",
].join("\n")

function result(overrides: Partial<Validation> = {}): Validation {
  return {
    valid: true,
    config: {},
    split: {},
    split_text: '{"train":["a.pkl"]}',
    split_id: null,
    split_version: null,
    federated: roomSettings,
    receipt: { execution_supported: true },
    execution_supported: true,
    limitations: [],
    ...overrides,
  } as unknown as Validation
}

describe("federated requests", () => {
  it("sends only the config and checkpoint for validation", () => {
    const envelope = readEnvelope(federated)
    expect(validationPayload(envelope, federated, true)).toEqual({
      config_text: federated,
      checkpoint_id: null,
    })
    expect(validationPayload(envelope, federated, true)).not.toHaveProperty("split_id")
  })

  it("writes a null split and leaves the room settings to the document", () => {
    const envelope = readEnvelope(federated)
    const write = experimentWritePayload(envelope, federated, result(), true)
    expect(write).toMatchObject({
      name: "联邦实验",
      split_id: null,
      split_version: null,
      config_text: federated,
      split_text: '{"train":["a.pkl"]}',
    })
    // The server reads the room settings from the document itself.
    expect(write).not.toHaveProperty("federated")
    expect(write).not.toHaveProperty("federated_split_id")
  })

  it("detects a federated document from its room settings", () => {
    const envelope = readEnvelope(federated)
    expect(validationPayload(envelope, federated)).toEqual({
      config_text: federated,
      checkpoint_id: null,
    })
  })
})

describe("ordinary requests", () => {
  it("keeps the split reference", () => {
    const envelope = readEnvelope(ordinary)
    expect(validationPayload(envelope, ordinary)).toEqual({
      config_text: ordinary,
      split_id: "split-1",
      split_version: 3,
      checkpoint_id: null,
    })
    const write = experimentWritePayload(envelope, ordinary, result({ federated: null }))
    expect(write).toMatchObject({
      name: "普通实验",
      split_id: "split-1",
      split_version: 3,
    })
  })
})
