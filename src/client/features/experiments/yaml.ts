import { isScalar, parseDocument, stringify } from "yaml"
import { baseline } from "../../../contracts/compute/components/templates"
import { higherIsBetter, primaryMetric } from "../../../contracts/compute/metrics"
import { isTransfer } from "../../../contracts/compute/transfer"
import {
  type ExperimentConfig,
  type InferenceConfig,
  isEvaluation,
  isOnnx,
  type Partition,
  type TrainingConfig,
} from "../../../contracts/http/experiments"
import type { ModelManifest } from "../../../contracts/http/models"
import type { SourceModel, TransferConfig, WeightRef } from "../../../contracts/http/transfer"
import evaluate from "../../../deeplatform/configs/evaluate.yaml?raw"
import finetune from "../../../deeplatform/configs/finetune.yaml?raw"
import staged from "../../../deeplatform/configs/finetune_LPFT.yaml?raw"
import transformer from "../../../deeplatform/configs/matr.yaml?raw"
import training from "../../../deeplatform/configs/mix_large.yaml?raw"

export type Template = "train" | "evaluate" | "finetune" | "staged"
/** deeplatform 的示例配置。新草稿与它们只差名称、划分和已有权重的引用。 */
const examples: Record<Template, string> = {
  train: training,
  evaluate: evaluate,
  finetune: finetune,
  staged: staged,
}

export type Change = [path: string, value: unknown]
type Document = ReturnType<typeof parseDocument>

/** Replace scalars in place to keep comments. An undefined value removes only that entry. */
export function updateYaml(yaml: string, change: (doc: Document) => Change[]) {
  const doc = parseDocument(yaml)
  if (doc.errors.length) throw new Error("请先修复 YAML 语法，再使用快捷操作。")
  const changes = change(doc)
  const edits: { start: number; end: number; text: string }[] = []
  for (const [path, value] of changes) {
    const node = doc.getIn(path.split("."), true)
    if (isScalar(node) && node.range && value !== undefined && (value === null || typeof value !== "object")) {
      edits.push({ start: node.range[0], end: node.range[1], text: stringify(value, { lineWidth: 0 }).trimEnd() })
    }
  }
  if (edits.length === changes.length) {
    let next = yaml
    for (const edit of edits.sort((a, b) => b.start - a.start))
      next = next.slice(0, edit.start) + edit.text + next.slice(edit.end)
    return next
  }
  for (const [path, value] of changes) {
    if (value === undefined) doc.deleteIn(path.split("."))
    else doc.setIn(path.split("."), doc.createNode(value))
  }
  return doc.toString({ lineWidth: 0 })
}

const network = {
  width: "d_model",
  inner_width: "d_ff",
  cycle_layers: "e_layers",
  sequence_layers: "d_layers",
  dropout: "dropout",
  attention_heads: "n_heads",
} as const

/**
 * 一份示例配置，带上实验名称和划分。CPMLP 的训练配置取自 mix_large，CPTransformer 取自 matr。
 * 示例里的 device 是平台自己的写法（cuda:0）；新建的实验默认由调度器分配显卡。
 */
export function experimentYaml(template: Template, name: string, part: Pick<Partition, "binding">, model = "CPMLP") {
  const text = template === "train" && model === "CPTransformer" ? transformer : examples[template]
  return updateYaml(text, () => [
    ["mate.experiment", name],
    ["mate.device", "auto"],
    ["datafactory.params.dataset", part.binding],
  ])
}

/** 模型结构。数据工厂与模型的观察窗口和采样点必须一致，迁移时模型保留源模型的窗口。 */
function modelValues(config: TrainingConfig, transfer: boolean): Change[] {
  return [
    ["model.type", config.model],
    ["model.params.charge_discharge_length", config.points_per_cycle],
    [
      "model.params.early_cycle_threshold",
      transfer ? ((config as TransferConfig).source_cycles ?? config.early_cycles) : config.early_cycles,
    ],
    ...(Object.entries(network) as [keyof typeof network, string][]).flatMap(([field, param]): Change[] =>
      field === "attention_heads" && config.model !== "CPTransformer" ? [] : [[`model.params.${param}`, config[field]]],
    ),
  ]
}

/** 训练参数和模型结构，供沿用一次运行的配置时使用。 */
function trainingValues(config: TrainingConfig, transfer: boolean): Change[] {
  return [
    ["mate.seed", config.seed],
    ["mate.epochs", config.epochs],
    ["mate.lr", config.learning_rate],
    ["datafactory.params.batch_size", config.batch_size],
    ...modelValues(config, transfer),
  ]
}

/**
 * 由工作台内部的配置生成平台格式的 YAML，用于打开旧版快照、生成组件示例和发起域诊断。
 * 微调方式和已有权重都按平台的写法表达。
 */
export function yamlFor(config: ExperimentConfig, part: Pick<Partition, "binding">, name: string) {
  const graph = isOnnx(config)
  const evaluation = isEvaluation(config)
  const transfer = isTransfer(config)
  const staged = transfer && config.transfer_strategies.includes("staged")
  const template: Template = evaluation ? "evaluate" : staged ? "staged" : transfer ? "finetune" : "train"
  const values: Change[] = [
    ["mate.experiment", name],
    ["datafactory.params.dataset", part.binding],
    ["datafactory.params.early_cycle_threshold", config.early_cycles],
    ["datafactory.params.charge_discharge_len", config.points_per_cycle],
  ]
  values.push(["mate.device", config.device])
  if (config.metrics?.length) {
    const components = new Map(config.metrics.map((m) => [m.component ?? m.name, m]))
    const declarations = Array.from(components, ([name, m]) => ({
      type: m.type,
      name,
      ...(m.k === undefined ? {} : { params: { k: m.k } }),
    }))
    const used = Object.fromEntries(config.metrics.map((m) => [m.name, `@${m.component ?? m.name}`]))
    values.push(["metric", declarations], ["validate.params.used_metric", used])
    if (!evaluation) {
      for (const [index, stage] of (staged ? ["LP", "FT"] : ["train"]).entries()) {
        const spec = primaryMetric(config, stage)
        if (!spec) continue
        const stop = stage === "LP" ? config.components?.earlyStopLP : config.components?.earlyStop
        const prefix = `others.${index}.params`
        values.push(
          [`${prefix}.monitor`, spec.name],
          [`${prefix}.which_is_better`, stop?.whichIsBetter ?? (higherIsBetter(config, spec) ? "higher" : "less")],
        )
        if (stop) values.push([`${prefix}.enable`, stop.enabled ?? true])
      }
    }
  }
  if (evaluation) {
    if (config.evaluation_role === "validation") values.push(["mate.evaluation_role", "validation"])
  } else {
    values.push(...trainingValues(config as TrainingConfig, !!transfer))
    if (config.components?.loss === "mae") values.push(["loss.type", "l1"])
  }
  if (graph) values.push(["mate.pretrain_path", `models/${config.model_asset_id}`])
  else if (evaluation) values.push(["mate.pretrain_path", `runs/${config.weight_run_id}/${config.checkpoint}`])
  else if (transfer) values.push(["mate.pretrain_path", `runs/${config.source_run_id}/${config.source_checkpoint}`])
  if (transfer) {
    if (config.target_train_sizes || (config.seed_repeats ?? 1) > 1)
      values.push([
        "mate.transfer",
        { target_train_sizes: config.target_train_sizes, seed_repeats: config.seed_repeats ?? 1 },
      ])
    if (staged) values.push(["task.params.lp_epochs", config.head_epochs])
    else
      values.push([
        "optimizers.params.used_parameters",
        config.transfer_strategies.includes("head") ? ["head_output"] : "ALL",
      ])
  }
  if (evaluation) {
    // 评估沿用原网络：类型和结构取自被评估的模型。ONNX 的输入形状在模型清单里。
    if (graph) values.push(["model", { type: "ONNX", name: "model" }])
    else values.push(...modelValues(config as unknown as TrainingConfig, false))
  }
  const text = template === "train" && config.model === "CPTransformer" ? transformer : examples[template]
  return updateYaml(text, () => values)
}

/** 用已登记的 ONNX 模型评估一个划分。输入形状取自模型清单。 */
export function inferenceYaml(
  part: Partition,
  asset: Pick<ModelManifest, "modelSha256" | "shape">,
  assetId: string,
  role: InferenceConfig["evaluation_role"],
  name: string,
) {
  return yamlFor(
    {
      ...baseline(),
      device: "cpu",
      dataset_version_id: part.versionId,
      split_id: part.id,
      model: "ONNX",
      evaluation_role: role,
      model_asset_id: assetId,
      model_sha256: asset.modelSha256,
      early_cycles: asset.shape[1],
      points_per_cycle: asset.shape[3],
    },
    part,
    name,
  )
}

/** 用一次运行归档的训练权重评估一个划分。模型结构和观察窗口沿用该次运行。 */
export function weightYaml(
  part: Partition,
  run: SourceModel,
  weight: WeightRef,
  role: InferenceConfig["evaluation_role"],
  name: string,
) {
  return yamlFor(
    {
      ...run.config,
      device: "auto",
      dataset_version_id: part.versionId,
      split_id: part.id,
      evaluation_role: role,
      weight_run_id: run.id,
      checkpoint: weight.name,
      model_sha256: weight.digest,
    },
    part,
    name,
  )
}

/** 微调方式对应平台的三种写法：BatteryLifeFinetune 配 ALL 或 [head_output]，以及 LPFT。 */
export type TransferMethod = "full" | "head" | "staged"
export const transferMethods: Record<TransferMethod, string> = {
  full: "全量微调",
  head: "只训练预测头",
  staged: "先训练预测头，再全量微调",
}

/** 迁移实验沿用源模型的网络和观察窗口，一份配置对应一种微调方式。 */
export function transferYaml(
  source: SourceModel,
  weight: WeightRef,
  target: Partition,
  name: string,
  method: TransferMethod,
  cutoff = source.config.early_cycles,
) {
  return yamlFor(
    {
      ...source.config,
      device: "auto",
      dataset_version_id: target.versionId,
      split_id: target.id,
      source_run_id: source.id,
      source_cycles: source.config.early_cycles,
      early_cycles: cutoff,
      source_checkpoint: weight.name,
      source_sha256: weight.digest,
      transfer_strategies: [method],
      head_epochs: method === "staged" ? 10 : 0,
      seed_repeats: 1,
    },
    target,
    name,
  )
}
