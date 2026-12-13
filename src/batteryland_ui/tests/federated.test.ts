import { describe, expect, it } from "vitest"
import type { TrainingTask } from "../src/api/types"
import {
  federatedStrategies,
  federatedTask,
  parseFederatedClients,
  strategyFields,
} from "../src/lib/federated"

const federatedTaskDescriptor: TrainingTask = {
  type: "BatteryLifeFederated",
  kind: "federated",
  requires_checkpoint: false,
  evaluation_only: false,
  schema: { type: "object", properties: {}, required: [] },
  federated: {
    runner: "deeplatform/federated-runner/v1",
    strategies: [
      {
        name: "fedavg",
        description: "Sample-weighted Federated Averaging.",
        parameters: { type: "object", properties: {}, additionalProperties: false },
      },
      {
        name: "fedprox",
        description: "FedAvg with a proximal term.",
        parameters: {
          type: "object",
          properties: {
            mu: { type: "number", minimum: 0, description: "Strength of the proximal term." },
          },
          required: ["mu"],
          additionalProperties: false,
        },
      },
    ],
  },
}

const ordinaryDescriptor: TrainingTask = {
  type: "BatteryLifeRun",
  kind: "train",
  requires_checkpoint: false,
  evaluation_only: false,
  schema: {},
}

describe("federated task descriptors", () => {
  it("finds the declared task and its strategies, or nothing", () => {
    expect(federatedTask([ordinaryDescriptor, federatedTaskDescriptor])?.type).toBe("BatteryLifeFederated")
    expect(federatedTask([ordinaryDescriptor])).toBeUndefined()
    expect(federatedStrategies(federatedTaskDescriptor).map((item) => item.name)).toEqual([
      "fedavg",
      "fedprox",
    ])
  })

  it("lists the parameter fields of one strategy", () => {
    expect(strategyFields(federatedStrategies(federatedTaskDescriptor)[1])).toEqual([
      {
        name: "mu",
        kind: "number",
        required: true,
        description: "Strength of the proximal term.",
        minimum: 0,
        maximum: null,
        values: [],
      },
    ])
    expect(strategyFields(federatedStrategies(federatedTaskDescriptor)[0])).toEqual([])
  })
})

describe("federated_clients.json", () => {
  const file = {
    selection_rule: "last_round",
    best_round: null,
    last_round: 2,
    rounds: {
      best: null,
      last: {
        round: 2,
        clients: [
          {
            name: "客户端1",
            samples: 10,
            train: { loss: 0.5 },
            evaluation: { validation: { mape: 0.3 }, test: { mape: 0.4, acc15: 0.6 } },
          },
          { name: "客户端2", samples: 9, train: { loss: 0.4 }, evaluation: {} },
        ],
      },
    },
  }

  it("reads the last round and each client's final evaluation", () => {
    const parsed = parseFederatedClients(JSON.stringify(file))

    expect(parsed?.selectionRule).toBe("last_round")
    expect(parsed?.best).toBeNull()
    expect(parsed?.last?.round).toBe(2)
    expect(parsed?.last?.clients[0]).toEqual({
      name: "客户端1",
      samples: 10,
      loss: 0.5,
      validation: [{ name: "mape", value: 0.3 }],
      test: [
        { name: "mape", value: 0.4 },
        { name: "acc15", value: 0.6 },
      ],
    })
  })

  it("keeps an empty evaluation empty instead of inventing metrics", () => {
    const parsed = parseFederatedClients(JSON.stringify(file))

    expect(parsed?.last?.clients[1]).toEqual({
      name: "客户端2",
      samples: 9,
      loss: 0.4,
      validation: [],
      test: [],
    })
  })

  it("treats missing or unexpected files as absent", () => {
    expect(parseFederatedClients(null)).toBeNull()
    expect(parseFederatedClients("not json")).toBeNull()
    expect(parseFederatedClients(JSON.stringify({ rounds: {} }))).toBeNull()
    expect(parseFederatedClients(JSON.stringify({ rounds: { last: { round: 1 } } }))).toBeNull()
  })
})
