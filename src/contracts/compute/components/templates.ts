import { stringify } from "yaml"
import {
  type EvaluationRole,
  type ExperimentConfig,
  evaluationRole,
  isEvaluation,
  isWeightEvaluation,
  type ModelName,
  models,
  type NetworkConfig,
  numberFields,
  numericKeys,
  type Partition,
  type TrainingComponents,
} from "../../http/experiments"
import type { ModelManifest } from "../../http/models"
import type { SourceModel, WeightRef } from "../../http/transfer"
import { clientSplits, isFederated } from "../federation"
import { isTransfer } from "../transfer"

export type SplitBinding = Pick<Partition, "dataset" | "id" | "split" | "versionId">
type Section = Record<string, unknown>

const defaults = Object.fromEntries(numericKeys.map((key) => [key, numberFields[key].initial])) as Record<
  keyof typeof numberFields,
  number
>
const base = { schema_version: 1, target_task_type: "eol", device: "auto" } as const

export function baseline(part: SplitBinding, model: ModelName = models[0]): NetworkConfig {
  return {
    ...base,
    ...defaults,
    components: { optimizer: "adamBuilder", weightDecay: 0, loss: "mse" },
    model,
    dataset_version_id: part.versionId,
    split_id: part.id,
  }
}

function trainingSections(config: NetworkConfig) {
  const components: TrainingComponents = config.components ?? {
    optimizer: "adamWBuilder",
    weightDecay: 0.01,
    loss: "mse",
  }
  const { optimizer, weightDecay, scheduler, loss, earlyStop, batchLogInterval } = components
  return {
    optimizers: {
      type: optimizer,
      name: "optimizer",
      params: { model: "@model", lr: "@lr", weight_decay: weightDecay },
    },
    ...(scheduler && {
      schedulers: {
        type: "oneCycleLRBuilder",
        name: "scheduler",
        params: {
          train_epochs: "@epochs",
          max_lr: scheduler.maxLr === config.learning_rate ? "@lr" : scheduler.maxLr,
          pct_start: scheduler.pctStart,
        },
      },
    }),
    loss: { type: loss },
    ...(batchLogInterval && { hook: [{ type: "print_batch_log", params: { interval: batchLogInterval } }] }),
    ...(earlyStop && {
      others: [
        {
          type: "earlystop",
          name: "early_stop",
          params: {
            enable: true,
            patience: earlyStop.patience,
            least_epoch: earlyStop.leastEpoch,
            monitor: earlyStop.monitor,
            which_is_better: "less",
            delta: earlyStop.delta,
          },
        },
      ],
    }),
  }
}

/** Only the batteryland envelope depends on the library. The remaining scopes are DeepPlatform components. */
export function componentYaml(config: ExperimentConfig, name: string, part: SplitBinding, parts: SplitBinding[] = []) {
  const evaluation = isEvaluation(config)
  const transfer = isTransfer(config)
  const fed = isFederated(config)
  const binding = (p: SplitBinding) => ({ id: p.id, version: p.split || undefined })
  const batteryland: Section = { name }
  if (fed) {
    batteryland.federated = {
      expected_clients: config.additional_splits.length + 1,
      rounds: config.epochs,
      local_epochs: config.local_epochs,
      strategy: { name: config.federated_strategy, parameters: config.strategy_parameters ?? {} },
    }
    batteryland.clients = clientSplits(config).map((id, i) => {
      const p = id === part.id ? part : parts.find((p) => p.id === id)
      return { ...(p ? binding(p) : { id }), name: config.client_names?.[i] }
    })
  } else batteryland.split = binding(part)
  if (evaluation) {
    batteryland.evaluation_role = evaluationRole(config)
    if (isWeightEvaluation(config)) {
      batteryland.checkpoint = config.weight_run_id
      batteryland.weights = { file: config.checkpoint, sha256: config.model_sha256 }
    } else batteryland.onnx = { id: config.model_asset_id, sha256: config.model_sha256 }
  } else {
    batteryland.mc_samples = config.mc_samples
    if (transfer) {
      batteryland.checkpoint = config.source_run_id
      batteryland.weights = { file: config.source_checkpoint, sha256: config.source_sha256 }
      batteryland.transfer = {
        strategies: config.transfer_strategies,
        target_train_sizes: config.target_train_sizes,
        head_epochs: config.head_epochs,
        seed_repeats: config.seed_repeats ?? 1,
      }
    }
  }
  const mate: Section = { seed: evaluation ? 42 : config.seed, device: config.device, experiment: name }
  if (!evaluation) {
    if (!fed) mate.epochs = config.epochs
    mate.lr = config.learning_rate
  }
  mate.cycles = config.early_cycles
  mate.points = config.points_per_cycle
  const task = evaluation
    ? "BatteryLifeEvaluate"
    : fed
      ? "BatteryLifeFederated"
      : transfer
        ? "BatteryLifeFinetune"
        : "BatteryLifeRun"
  const params: Section = {
    dataset: fed ? "clients" : part.dataset,
    ...(!evaluation && { batch_size: config.batch_size }),
    early_cycle_threshold: "@cycles",
    charge_discharge_len: "@points",
  }
  const model = {
    type: config.model,
    name: "model",
    ...(!evaluation && {
      params: {
        d_model: config.width,
        d_ff: config.inner_width,
        e_layers: config.cycle_layers,
        d_layers: config.sequence_layers,
        ...(config.model === "CPTransformer" && { n_heads: config.attention_heads }),
        dropout: config.dropout,
        early_cycle_threshold: transfer ? (config.source_cycles ?? config.early_cycles) : "@cycles",
        charge_discharge_length: "@points",
      },
    }),
  }
  const metric = config.metrics?.map((m) => ({
    type: m.type,
    ...(m.type !== m.name && { name: m.name }),
    ...(m.k !== undefined && { params: { k: m.k } }),
  })) ?? [{ type: "mae" }, { type: "rmse" }, { type: "mape" }]
  const used_metric = Object.fromEntries(
    metric.map((m) => {
      const key = "name" in m && m.name ? m.name : m.type
      return [key, `@${key}`]
    }),
  )
  const document: Section = {
    batteryland,
    mate,
    task: { type: task },
    runtime: { type: "accelerator", name: "accelerator", params: { device: "@device" } },
    datafactory: { type: "BatteryLifeDatasetFactory", params },
    model,
    ...(!evaluation && trainingSections(config)),
    metric,
    validate: { type: "batteryLifeValidate", params: { used_metric } },
  }
  for (const [scope, item] of Object.entries(config.extensions ?? {})) {
    if (evaluation && scope !== "model") continue
    const params = scope === "optimizers" ? { ...item.params, model: "@model", lr: "@lr" } : item.params
    document[scope] = {
      type: item.type,
      name: scope === "optimizers" ? "optimizer" : scope,
      ...(Object.keys(params).length && { params }),
    }
  }
  return Object.entries(document)
    .map(([key, value]) => stringify({ [key]: value }, { lineWidth: 0 }))
    .join("\n")
}

export function inferenceTemplate(
  part: Partition,
  assetId: string,
  model: Pick<ModelManifest, "modelSha256" | "shape">,
  role: EvaluationRole,
  name: string,
) {
  return componentYaml(
    {
      ...base,
      device: "cpu",
      dataset_version_id: part.versionId,
      split_id: part.id,
      model: "ONNX",
      evaluation_role: role,
      model_asset_id: assetId,
      model_sha256: model.modelSha256,
      early_cycles: model.shape[1],
      points_per_cycle: model.shape[3],
    },
    name,
    part,
  )
}

export function weightTemplate(
  part: Partition,
  run: SourceModel,
  weight: WeightRef,
  role: EvaluationRole,
  name: string,
) {
  return componentYaml(
    {
      ...base,
      dataset_version_id: part.versionId,
      split_id: part.id,
      model: run.config.model,
      evaluation_role: role,
      weight_run_id: run.id,
      checkpoint: weight.name,
      ...(run.config.extensions?.model ? { extensions: { model: run.config.extensions.model } } : {}),
      model_sha256: weight.digest,
      early_cycles: run.config.early_cycles,
      points_per_cycle: run.config.points_per_cycle,
    },
    name,
    part,
  )
}
