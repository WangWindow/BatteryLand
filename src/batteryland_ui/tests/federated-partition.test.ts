import { describe, expect, it } from "vitest"
import type { Experiment, FederatedSplit } from "../src/api/types"
import { federatedPartition } from "../src/pages/experiment-detail"

const payload = {
  dataset: "CALCE",
  clients: [
    { name: "client-1", files: ["a.pkl", "b.pkl"] },
    { name: "client-2", files: ["c.pkl"] },
  ],
  val: ["val.pkl"],
  test: ["test.pkl"],
}

const computedText = [
  "batteryland:",
  "  name: 联邦实验",
  "  split:",
  "    id: base-split",
  "    version: 3",
  "  federated:",
  "    method: dirichlet",
  "    client_count: 2",
  "    alpha: 0.5",
  "    seed: 42",
].join("\n")

const legacyText = ["batteryland:", "  name: 旧联邦实验", "  federated_split: fed-legacy"].join("\n")

function row(patch: Partial<Experiment>): Experiment {
  return {
    id: "experiment-1",
    experiment_id: "experiment-1",
    name: "联邦实验",
    split: payload,
    split_id: null,
    split_version: null,
    federated_split_id: "fed-1",
    config_text: computedText,
    split_counts: { train: 3, val: 1, test: 1 },
    receipt: {
      split_ref: {
        federated: {
          base_split: { id: "base-split", version: 3 },
          content_hash: "abcdef0123456789",
        },
      },
    },
    ...patch,
  } as unknown as Experiment
}

function loaded(patch: Partial<FederatedSplit> = {}): FederatedSplit {
  return {
    id: "fed-1",
    name: "auto:abcdef",
    dataset: "CALCE",
    base_split_id: "base-split",
    base_split_version: 3,
    content_hash: "abcdef0123456789",
    method: "dirichlet",
    seed: 42,
    client_count: 2,
    ratio: null,
    alpha: 0.5,
    revision: 1,
    counts: { clients: 2, members: 3, val: 1, test: 1 },
    payload,
    created_at: "",
    updated_at: "",
    ...patch,
  } as FederatedSplit
}

describe("federated detail partition", () => {
  it("states the computed settings without the stored partition row", () => {
    const view = federatedPartition(row({}), undefined)
    expect(view).toMatchObject({
      dataset: "CALCE",
      baseSplitId: "base-split",
      baseSplitVersion: 3,
      method: "dirichlet",
      clientCount: 2,
      ratio: null,
      alpha: 0.5,
      seed: 42,
      contentHash: "abcdef0123456789",
      members: 3,
      valCount: 1,
      testCount: 1,
    })
    expect(view.clients.map((client) => client.name)).toEqual(["client-1", "client-2"])
  })

  it("uses the stored legacy row the same way as a computed row", () => {
    const legacy = row({
      config_text: legacyText,
      receipt: { federated_id: "fed-1" },
    })
    const view = federatedPartition(legacy, loaded({ method: "random", alpha: null }))
    expect(view).toMatchObject({
      dataset: "CALCE",
      baseSplitVersion: 3,
      method: "random",
      seed: 42,
      contentHash: "abcdef0123456789",
    })
  })

  it("falls back to the persisted payload when the row is missing", () => {
    const computed = federatedPartition(row({}), undefined)
    expect(computed.contentHash).toBe("abcdef0123456789")
    const legacy = federatedPartition(
      row({ config_text: legacyText, receipt: { federated_id: "fed-1" } }),
      undefined,
    )
    expect(legacy).toMatchObject({
      dataset: "CALCE",
      baseSplitId: null,
      baseSplitVersion: null,
      method: null,
      seed: null,
      contentHash: null,
      members: 3,
    })
    expect(legacy.clients).toHaveLength(2)
  })
})
