import { parseDocument, stringify } from "yaml"
import type { Component } from "../api/types"
import { isRecord, parseYamlDocument, serializeYaml, setDatasetInDocument } from "./config-document"
import { enabledComponents } from "./task-support"

type Config = Record<string, unknown>
export type DraftShape = "train" | "finetune" | "evaluate"

export type InitialConfigOptions = {
  /** Task family whose starter components should be written. */
  shape?: DraftShape
  /** Override the task type, used for tasks registered in the component catalog. */
  taskType?: string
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
 * BatteryLifeRun draft; fine-tune and evaluate reuse the model/data sections but
 * only include the components their task reads. The bound checkpoint is stored
 * separately and its model section is filled by the editor.
 */
export function initialConfig(
  components: Component[],
  splitName: string,
  options: InitialConfigOptions = {},
): string {
  const shape = options.shape ?? "train"
  const taskType = options.taskType ?? componentType(components, "task", defaultTaskType(shape))
  return defaultConfig(components, splitName, shape, taskType)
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
  const result: Config = {}
  for (const [key, value] of Object.entries(target.value)) {
    if (key === "mate") {
      result.mate = mergeMate(source.value.mate, value, options.shape)
    } else if (key === "task") {
      result.task = { type: target.value.task && isRecord(target.value.task) ? target.value.task.type : "" }
    } else if (taskScopes.has(key) || Object.hasOwn(source.value, key)) {
      // Optimizer/scheduler/loss/early-stop sections belong to the training
      // shape. Keep the user's values when the target shape has them, and use
      // the generated defaults when the previous shape had no such section.
      result[key] = Object.hasOwn(source.value, key) ? source.value[key] : value
    } else {
      result[key] = value
    }
  }
  for (const [key, value] of Object.entries(source.value)) {
    if (Object.hasOwn(result, key) || key === "mate" || key === "task") continue
    if (options.shape === "evaluate" && taskScopes.has(key)) continue
    result[key] = value
  }
  const document = parseDocument(stringify(result, { lineWidth: 100 }))
  if (splitName) {
    const factory = enabledComponents(components).find(
      (item) =>
        item.scope === "datafactory" && item.type.toLowerCase() === "batterylandbatterylifedatasetfactory",
    )
    setDatasetInDocument(document, splitName, factory?.type)
  }
  return serializeYaml(document)
}

const taskScopes = new Set(["optimizers", "schedulers", "loss", "others"])

function defaultTaskType(shape: DraftShape): string {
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
    if (shape === "train" && key === "pretrain_path") continue
    merged[key] = value
  }
  return merged
}

function defaultConfig(
  components: Component[],
  splitName: string,
  shape: DraftShape,
  taskType: string,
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
  const modelType = type("model", "CPMLP")
  const datafactoryType = type("datafactory", "BatteryLandBatteryLifeDatasetFactory")
  const baseMate =
    shape === "evaluate"
      ? { seed: 42, device: "auto", experiment: "BatteryLand" }
      : { seed: 42, device: "auto", experiment: "BatteryLand", epochs: 100, lr: 0.0001 }
  const config: Config = {
    mate: baseMate,
    task: { type: taskType },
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
  if (shape !== "evaluate") {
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
  if (shape !== "evaluate") {
    // BatteryLifeRun and BatteryLifeFinetune unconditionally read
    // context.early_stop, so their starter drafts include it even when the
    // component catalog is unavailable.
    config.others = [
      {
        type: earlyStop?.type ?? "earlystop",
        name: "early_stop",
        params: {
          enable: true,
          patience: 5,
          least_epoch: 5,
          monitor: metricTypes[0].toLowerCase(),
          which_is_better: "less",
        },
      },
    ]
  }
  return stringify(config, { lineWidth: 100 })
}
