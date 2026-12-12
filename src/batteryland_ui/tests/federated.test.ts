import { describe, expect, it } from "vitest"
import type { TrainingTask } from "../src/api/types"
import { parseYamlDocument } from "../src/lib/config-document"
import {
  applyFederatedTask,
  defaultFederatedForm,
  federatedFormFromConfig,
  federatedStrategies,
  federatedTask,
  federatedTaskParams,
  parseFederatedClients,
  strategyFields,
} from "../src/lib/federated"

const federatedTaskDescriptor: TrainingTask = {
  type: "BatteryLifeFederated",
  kind: "federated",
  requires_checkpoint: false,
  evaluation_only: false,
  schema: {},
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

const baseConfig = `mate:
  seed: 42
  device: auto
task:
  type: BatteryLifeFederated
  params:
    strategy:
      name: fedavg
      parameters: {}
    rounds: 3
    local_epochs: 2
model:
  type: CPMLP
`

describe("federated task descriptors", () => {
  it("finds the declared task and its strategies, or nothing", () => {
    expect(federatedTask([ordinaryDescriptor, federatedTaskDescriptor])?.type).toBe("BatteryLifeFederated")
    expect(federatedTask([ordinaryDescriptor])).toBeUndefined()
    expect(federatedStrategies(federatedTaskDescriptor).map((item) => item.name)).toEqual([
      "fedavg",
      "fedprox",
    ])
  })

  it("lists only the top-level parameter fields of one strategy", () => {
    const fields = strategyFields(federatedStrategies(federatedTaskDescriptor)[1])

    expect(fields).toEqual([
      {
        name: "mu",
        kind: "number",
        required: true,
        description: "Strength of the proximal term.",
        minimum: 0,
        maximum: null,
      },
    ])
    expect(strategyFields(federatedStrategies(federatedTaskDescriptor)[0])).toEqual([])
  })

  it("defaults to the first declared strategy", () => {
    expect(defaultFederatedForm(federatedTaskDescriptor)).toEqual({
      strategy: "fedavg",
      parameters: {},
      rounds: "10",
      localEpochs: "1",
    })
  })
})

describe("federated task parameters", () => {
  it("converts numeric fields and keeps invalid text for the server to reject", () => {
    const params = federatedTaskParams(
      { strategy: "fedprox", parameters: { mu: "0.25" }, rounds: "4", localEpochs: "2" },
      federatedTaskDescriptor,
    )

    expect(params).toEqual({
      strategy: { name: "fedprox", parameters: { mu: 0.25 } },
      rounds: 4,
      local_epochs: 2,
    })

    const invalid = federatedTaskParams(
      { strategy: "fedprox", parameters: { mu: "abc" }, rounds: "", localEpochs: "x" },
      federatedTaskDescriptor,
    )
    expect(invalid.strategy.parameters).toEqual({ mu: "abc" })
    expect(invalid.rounds).toBe("")
    expect(invalid.local_epochs).toBe("x")
  })

  it("rewrites only the task node of a draft", () => {
    const text = applyFederatedTask(
      baseConfig,
      { strategy: "fedprox", parameters: { mu: "0.1" }, rounds: "2", localEpochs: "1" },
      "BatteryLifeFederated",
      federatedTaskDescriptor,
    )
    const parsed = parseYamlDocument(text)

    expect(parsed.error).toBeNull()
    const value = parsed.value as Record<string, unknown>
    expect(value.mate).toEqual({ seed: 42, device: "auto", epochs: 1 })
    expect(value.model).toEqual({ type: "CPMLP" })
    expect(value.task).toEqual({
      type: "BatteryLifeFederated",
      params: {
        strategy: { name: "fedprox", parameters: { mu: 0.1 } },
        rounds: 2,
        local_epochs: 1,
      },
    })
  })

  it("leaves an invalid draft untouched", () => {
    expect(
      applyFederatedTask(
        "task: [unclosed",
        defaultFederatedForm(federatedTaskDescriptor),
        "x",
        federatedTaskDescriptor,
      ),
    ).toBe("task: [unclosed")
  })

  it("reads a stored draft back into form state", () => {
    const parsed = parseYamlDocument(baseConfig)

    expect(federatedFormFromConfig(parsed.value, federatedTaskDescriptor)).toEqual({
      strategy: "fedavg",
      parameters: {},
      rounds: "3",
      localEpochs: "2",
    })
    expect(federatedFormFromConfig({}, federatedTaskDescriptor)).toEqual(
      defaultFederatedForm(federatedTaskDescriptor),
    )
  })
})

describe("federated_clients.json", () => {
  const file = {
    selection_rule: "lowest_validation_mape",
    best_round: 1,
    last_round: 2,
    rounds: {
      best: {
        round: 1,
        clients: [
          {
            name: "client-1",
            samples: 10,
            train: { loss: 0.5 },
            evaluation: { mape: 0.3, acc15: 0.4, rmse: 0.2 },
          },
        ],
      },
      last: {
        round: 2,
        clients: [{ name: "client-2", samples: 9, train: { loss: 0.4 }, evaluation: {} }],
      },
    },
  }

  it("reads the best and last round of each client", () => {
    const parsed = parseFederatedClients(JSON.stringify(file))

    expect(parsed?.selectionRule).toBe("lowest_validation_mape")
    expect(parsed?.best).toEqual({
      round: 1,
      clients: [{ name: "client-1", samples: 10, loss: 0.5, mape: 0.3, acc15: 0.4, rmse: 0.2 }],
    })
    expect(parsed?.last?.clients[0]).toEqual({
      name: "client-2",
      samples: 9,
      loss: 0.4,
      mape: null,
      acc15: null,
      rmse: null,
    })
  })

  it("shows room clients without inventing validation-best metrics", () => {
    const parsed = parseFederatedClients(
      JSON.stringify({
        selection_rule: "last_round",
        best_round: null,
        last_round: 2,
        rounds: {
          best: null,
          last: {
            round: 2,
            clients: [
              { name: "client-1", samples: 10, train: { loss: 0.4 }, evaluation: {} },
              { name: "client-2", samples: 7, train: { loss: 0.6 }, evaluation: {} },
            ],
          },
        },
      }),
    )

    expect(parsed?.selectionRule).toBe("last_round")
    expect(parsed?.best).toBeNull()
    expect(parsed?.last?.round).toBe(2)
    expect(parsed?.last?.clients).toEqual([
      { name: "client-1", samples: 10, loss: 0.4, mape: null, acc15: null, rmse: null },
      { name: "client-2", samples: 7, loss: 0.6, mape: null, acc15: null, rmse: null },
    ])
  })

  it("treats missing or unexpected files as absent", () => {
    expect(parseFederatedClients(null)).toBeNull()
    expect(parseFederatedClients("not json")).toBeNull()
    expect(parseFederatedClients(JSON.stringify({ rounds: {} }))).toBeNull()
    expect(parseFederatedClients(JSON.stringify({ rounds: { best: { round: 1 } } }))).toBeNull()
  })
})
