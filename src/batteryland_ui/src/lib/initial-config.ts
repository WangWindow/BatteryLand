import { parseDocument, stringify } from "yaml"
import type { Component } from "../api/types"
import {
  batteryFactoryType,
  isRecord,
  parseYamlDocument,
  serializeYaml,
  setDatasetInDocument,
} from "./config-document"
import { enabledComponents, type TaskShape } from "./task-support"

type Config = Record<string, unknown>
export type DraftShape = TaskShape

export type InitialConfigOptions = {
  /** Task family whose starter components should be written. */
  shape?: DraftShape
  /** Override the task type, used for tasks registered by the training provider. */
  taskType?: string
  /** Task-level params for a draft whose task reads them (LPFT, federated). */
  taskParams?: Record<string, unknown>
}

function componentType(components: Component[], scope: string, preferred: string): string {
  const match = enabledComponents(components).find(
    (item) => item.scope === scope && item.type.toLowerCase() === preferred.toLowerCase(),
  )
  // Do not silently choose a different constructor when the preferred built-in
  // is absent; the known default name is safer than an unrelated component.
  return match?.type ?? preferred
}

/**
 * Build the starter YAML for a new experiment. Training keeps the existing
 * BatteryLifeRun draft; fine-tune, LPFT and evaluate reuse the model/data
 * sections but only include the components their task reads. The bound
 * checkpoint is stored separately and its model section is filled by the editor.
 */
export function initialConfig(
  components: Component[],
  splitName: string,
  options: InitialConfigOptions = {},
): string {
  const shape = options.shape ?? "train"
  const taskType = options.taskType ?? componentType(components, "task", defaultTaskType(shape))
  return defaultConfig(components, splitName, shape, taskType, options.taskParams)
}

/**
 * Rebuild an edited draft for another task shape without throwing away the
 * values both shapes understand. Task-level params and fields that only belong
 * to the previous capability are replaced by the target draft.
 */
export function convertConfigShape(
  text: string,
  components: Component[],
  splitName: string | undefined,
  options: InitialConfigOptions & { shape: DraftShape },
): string {
  const source = parseYamlDocument(text)
  const target = parseYamlDocument(initialConfig(components, splitName ?? "", options))
  if (source.error || target.error || !isRecord(source.value) || !isRecord(target.value)) {
    return initialConfig(components, splitName ?? "", options)
  }
  const sourceTask = isRecord(source.value.task) ? source.value.task.type : undefined
  const sourceShape = typeof sourceTask === "string" ? taskShapeOf(sourceTask) : undefined
  // Training keeps the user's optimizer and early-stop values when it turns
  // into a standard fine-tune. Every other switch rebuilds the task-level
  // sections from the target draft: LPFT needs six named components and the
  // supervised variants would otherwise keep a teacher hook or distillation
  // loss that the new task cannot use.
  const keepTaskScopes = options.shape === "finetune" && sourceShape !== "evaluate" && sourceShape !== "lpft"
  const result: Config = {}
  for (const [key, value] of Object.entries(target.value)) {
    if (key === "mate") {
      result.mate = mergeMate(source.value.mate, value, options.shape)
    } else if (key === "task") {
      result.task = target.value.task
    } else if (taskScopes.has(key)) {
      result[key] = keepTaskScopes && Object.hasOwn(source.value, key) ? source.value[key] : value
    } else if (Object.hasOwn(source.value, key)) {
      // Task-level sections belong to the target shape. Keep the user's values
      // for other shared sections, and use the generated defaults when the
      // source does not have them.
      result[key] = source.value[key]
    } else {
      result[key] = value
    }
  }
  for (const [key, value] of Object.entries(source.value)) {
    if (Object.hasOwn(result, key) || key === "mate" || key === "task") continue
    // Task-level sections are rebuilt above; do not append leftovers from the
    // previous shape (for example a teacher hook when moving away from LPFT).
    if (taskScopes.has(key) && !keepTaskScopes) continue
    result[key] = value
  }
  const document = parseDocument(stringify(result, { lineWidth: 100 }))
  if (splitName) setDatasetInDocument(document, splitName)
  return serializeYaml(document)
}

function taskShapeOf(type: string): DraftShape {
  const key = type.toLowerCase()
  if (key === "lpft") return "lpft"
  if (key === "batterylifefederated") return "federated"
  if (key === "batterylifeevaluate") return "evaluate"
  if (key === "batterylifefinetune") return "finetune"
  return "train"
}

const taskScopes = new Set(["optimizers", "schedulers", "loss", "others", "hook"])

function defaultTaskType(shape: DraftShape): string {
  if (shape === "lpft") return "LPFT"
  if (shape === "federated") return "BatteryLifeFederated"
  if (shape === "finetune") return "BatteryLifeFinetune"
  if (shape === "evaluate") return "BatteryLifeEvaluate"
  return "BatteryLifeRun"
}

function mergeMate(sourceMate: unknown, targetMate: unknown, shape: DraftShape): Config {
  const merged: Config = isRecord(targetMate) ? { ...targetMate } : {}
  if (!isRecord(sourceMate)) return merged
  for (const [key, value] of Object.entries(sourceMate)) {
    // Evaluate does not train, so epochs and lr are not part of its shape.
    if (shape === "evaluate" && (key === "epochs" || key === "lr")) continue
    // Only checkpoint-based tasks read a pretrained weight path.
    if ((shape === "train" || shape === "federated") && key === "pretrain_path") continue
    merged[key] = value
  }
  return merged
}

function defaultConfig(
  components: Component[],
  splitName: string,
  shape: DraftShape,
  taskType: string,
  taskParams?: Record<string, unknown>,
): string {
  const type = (scope: string, preferred: string) => componentType(components, scope, preferred)
  const available = enabledComponents(components)
  const metricTypes = ["mape", "mae", "rmse"].map(
    (name) =>
      available.find((item) => item.scope === "metric" && item.type.toLowerCase() === name)?.type ?? name,
  )
  const metricReferences = Object.fromEntries(
    metricTypes.map((type) => [type.toLowerCase(), `@${type.toLowerCase()}`]),
  )
  const earlyStop = available.find(
    (item) => item.scope === "others" && item.type.toLowerCase() === "earlystop",
  )
  const earlyStopType = earlyStop?.type ?? "earlystop"
  const modelType = type("model", "CPMLP")
  const datafactoryType = type("datafactory", batteryFactoryType)
  const baseMate =
    shape === "evaluate"
      ? { seed: 42, device: "auto", experiment: "BatteryLand" }
      : { seed: 42, device: "auto", experiment: "BatteryLand", epochs: 100, lr: 0.0001 }
  const config: Config = {
    mate: baseMate,
    task:
      shape === "lpft"
        ? { type: taskType, params: { lp_epochs: 10, ft_epochs: "@epochs" } }
        : shape === "federated"
          ? { type: taskType, params: taskParams ?? {} }
          : { type: taskType },
    runtime: { type: type("runtime", "accelerator"), name: "accelerator", params: { device: "@device" } },
    datafactory: {
      type: datafactoryType,
      params: {
        dataset: splitName,
        batch_size: 16,
        num_workers: 8,
        root_path: "datasets/batteryLife",
        seq_len: 1,
        eval_cycle_min: 1,
        eval_cycle_max: 100,
        charge_discharge_len: 300,
        early_cycle_threshold: 100,
        weighted_loss: false,
      },
    },
    model: {
      type: modelType,
      name: "model",
      params:
        modelType.toLowerCase() === "cpmlp"
          ? {
              d_ff: 256,
              d_model: 128,
              charge_discharge_length: 300,
              early_cycle_threshold: 100,
              dropout: 0,
              e_layers: 4,
              d_layers: 2,
            }
          : {},
    },
  }
  if (shape === "lpft") {
    // LPFT is a two-stage fine-tune: the head is warmed up first, then all
    // parameters are trained. Both stages need their own optimizer, scheduler
    // and early stop under the names the task reads.
    config.optimizers = [
      {
        type: type("optimizers", "adamBuilder"),
        name: "optimizer_LP",
        params: { model: "@model", lr: 0.001, used_parameters: ["head_output"] },
      },
      {
        type: type("optimizers", "adamBuilder"),
        name: "optimizer_FT",
        params: { model: "@model", lr: "@lr", used_parameters: "ALL" },
      },
    ]
    config.schedulers = [
      {
        type: type("schedulers", "oneCycleLRBuilder"),
        name: "scheduler_LP",
        params: { train_epochs: 10, max_lr: 0.001 },
      },
      {
        type: type("schedulers", "oneCycleLRBuilder"),
        name: "scheduler_FT",
        params: { train_epochs: "@epochs", max_lr: "@lr" },
      },
    ]
    config.loss = { type: type("loss", "mse") }
  } else if (shape !== "evaluate") {
    config.optimizers = {
      type: type("optimizers", "adamBuilder"),
      name: "optimizer",
      params: { model: "@model", lr: "@lr" },
    }
    config.schedulers = {
      type: type("schedulers", "oneCycleLRBuilder"),
      name: "scheduler",
      params: { train_epochs: "@epochs", max_lr: "@lr" },
    }
    config.loss = { type: type("loss", "mse") }
  }
  // BatteryLifeEvaluate reads the test loader only, so its draft stops before
  // the optimizer, scheduler, loss, and early-stop sections.
  config.metric = metricTypes.map((type) => ({ type }))
  config.validate = {
    type: type("validate", "batteryLifeValidate"),
    params: { used_metric: metricReferences },
  }
  const earlyStopParams = {
    enable: true,
    patience: 5,
    least_epoch: 5,
    monitor: metricTypes[0].toLowerCase(),
    which_is_better: "less",
  }
  if (shape === "lpft") {
    config.others = [
      { type: earlyStopType, name: "early_stop_LP", params: { ...earlyStopParams } },
      { type: earlyStopType, name: "early_stop_FT", params: { ...earlyStopParams } },
    ]
  } else if (shape !== "evaluate") {
    // BatteryLifeRun and BatteryLifeFinetune unconditionally read
    // context.early_stop, so their starter drafts include it even when the
    // component catalog is unavailable.
    config.others = [{ type: earlyStopType, name: "early_stop", params: earlyStopParams }]
  }
  return stringify(config, { lineWidth: 100 })
}
