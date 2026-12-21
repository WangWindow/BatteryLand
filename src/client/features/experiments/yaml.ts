import { isScalar, parseDocument } from "yaml"
import { embeddingModels, transferSupport } from "../../../contracts/compute/components/catalog"
import { modelParameters } from "../../../contracts/compute/components/templates"
import { higherIsBetter, metricParameters, primaryMetric } from "../../../contracts/compute/metrics"
import type { EvaluationAsset } from "../../../contracts/compute/onnx"
import {
  applyScalarEdits,
  checkpointPath,
  componentPath,
  onnxPath,
  type ScalarEdit,
} from "../../../contracts/compute/references"
import { defaultSeedRepeats, isTransfer } from "../../../contracts/compute/transfer"
import {
  type EvaluationRole,
  isWeightEvaluation,
  type MetricSpec,
  type Partition,
  type TrainingConfig,
  type WeightEvaluation,
} from "../../../contracts/http/experiments"
import { type DeploymentTarget, pointsPerCycle } from "../../../contracts/http/models"
import type { SourceModel, Strategy, WeightRef } from "../../../contracts/http/transfer"
import { exampleText, initialHeadEpochs, type Template } from "./examples"

export type Change = [path: string, value: unknown]
type Document = ReturnType<typeof parseDocument>

/** Replace scalars in place to keep comments. An undefined value removes only that entry. */
export function updateYaml(yaml: string, change: (doc: Document) => Change[]) {
  const doc = parseDocument(yaml)
  if (doc.errors.length) throw new Error("请先修复 YAML 语法，再使用快捷操作。")
  const changes = change(doc)
  const edits: ScalarEdit[] = []
  for (const [path, value] of changes) {
    const node = doc.getIn(path.split("."), true)
    if (isScalar(node) && node.range && value !== undefined && (value === null || typeof value !== "object")) {
      edits.push({ range: node.range, value })
    }
  }
  if (edits.length === changes.length) return applyScalarEdits(yaml, edits)
  for (const [path, value] of changes) {
    if (value === undefined) doc.deleteIn(path.split("."))
    else doc.setIn(path.split("."), doc.createNode(value))
  }
  return doc.toString({ lineWidth: 0 })
}

function stopChanges(doc: Document): Change[] {
  const path = [...componentPath(doc, "others", "early_stop"), "params", "enable"]
  return doc.hasIn(path) ? [[path.join("."), false]] : []
}

export function disableEarlyStop(text: string) {
  return updateYaml(text, stopChanges)
}

/** 从匹配的训练示例创建草稿，默认交给调度器选择设备。 */
export function experimentYaml(
  template: Template,
  name: string,
  part: Pick<Partition, "binding"> & Partial<Pick<Partition, "counts">>,
  model = embeddingModels()[0],
) {
  const text = exampleText(template, model)
  return updateYaml(text, (doc) => [
    ["mate.experiment", name],
    ["mate.device", "auto"],
    [`${componentPath(doc, "datafactory").join(".")}.params.dataset`, part.binding],
    ...(template === "train" && part.counts?.validation === 0 ? stopChanges(doc) : []),
  ])
}

/** 模型结构。数据工厂与模型的观察窗口和采样点必须一致，迁移时模型保留源模型的窗口。 */
function modelValues(config: TrainingConfig | WeightEvaluation): Change[] {
  const params = modelParameters(config)
  return [["model", { type: config.model, name: "model", ...(Object.keys(params).length && { params }) }]]
}

/** 训练参数和模型结构，供沿用一次运行的配置时使用。 */
function trainingValues(config: TrainingConfig): Change[] {
  return [
    ["mate.seed", config.seed],
    ["mate.epochs", config.epochs],
    ["mate.lr", config.learning_rate],
    ["datafactory.params.batch_size", config.batch_size],
  ]
}

function metricValues(metrics?: MetricSpec[]): Change[] {
  if (!metrics) return []
  const components = new Map(metrics.map((m) => [m.component ?? m.name, m]))
  const declarations = Array.from(components, ([name, m]) => {
    const params = metricParameters(m)
    return { type: m.type, name, ...(params && { params }) }
  })
  const used = Object.fromEntries(metrics.map((m) => [m.name, `@${m.component ?? m.name}`]))
  return [
    ["metric", declarations.length ? declarations : undefined],
    ["validate.params.used_metric", used],
  ]
}

/**
 * 由工作台内部的配置生成平台格式的 YAML，用于打开旧版快照、生成组件示例和发起域诊断。
 * 微调方式和已有权重都按平台的写法表达。
 */
export function yamlFor(config: TrainingConfig | WeightEvaluation, part: Pick<Partition, "binding">, name: string) {
  const evaluation = isWeightEvaluation(config)
  const transfer = !evaluation && isTransfer(config)
  const staged = transfer && config.transfer_strategies.includes("staged")
  const template: Template = evaluation ? "evaluate" : staged ? "staged" : transfer ? "finetune" : "train"
  const text = exampleText(template, config.model)
  const doc = parseDocument(text)
  const path = (scope: string, name?: string) => componentPath(doc, scope, name).join(".")
  const values: Change[] = [
    ["mate.experiment", name],
    ["datafactory.params.dataset", part.binding],
    ["datafactory.params.early_cycle_threshold", config.early_cycles],
    ["datafactory.params.charge_discharge_len", config.points_per_cycle],
  ]
  values.push(["mate.device", config.device])
  if (config.metrics?.length) {
    values.push(...metricValues(config.metrics))
    if (!evaluation) {
      for (const stage of staged ? ["LP", "FT"] : ["train"]) {
        const spec = primaryMetric(config, stage)
        if (!spec) continue
        const stop = stage === "LP" ? config.components?.earlyStopLP : config.components?.earlyStop
        const prefix = `${path("others", staged ? `early_stop_${stage}` : "early_stop")}.params`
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
    values.push(...trainingValues(config))
    const loss = config.components?.loss
    if (loss)
      values.push([
        "loss",
        { type: loss, ...(config.components?.lossParams && { params: config.components.lossParams }) },
      ])
  }
  if (evaluation) values.push(["mate.pretrain_path", config.pretrain_path ?? checkpointPath(config.weight_run_id)])
  else if (transfer) values.push(["mate.pretrain_path", config.pretrain_path ?? checkpointPath(config.source_run_id)])
  if (transfer) {
    if (config.target_train_sizes || (config.seed_repeats ?? defaultSeedRepeats) !== defaultSeedRepeats)
      values.push([
        "mate.transfer",
        { target_train_sizes: config.target_train_sizes, seed_repeats: config.seed_repeats ?? defaultSeedRepeats },
      ])
    const { head } = transferSupport(config)
    if (staged) {
      const epochs = doc.getIn(["task", "params", "lp_epochs"])
      const field =
        typeof epochs === "string" && epochs.startsWith("@") ? `mate.${epochs.slice(1)}` : "task.params.lp_epochs"
      values.push([field, config.head_epochs], [`${path("optimizers", "optimizer_LP")}.params.used_parameters`, head])
    } else {
      values.push([
        `${path("optimizers", "optimizer")}.params.used_parameters`,
        config.transfer_strategies.includes("head") ? head : "ALL",
      ])
    }
  }
  values.push(...modelValues(config))
  if (config.platform) {
    const { factory, validate } = config.platform
    const params: Record<string, unknown> = { ...factory.params, dataset: part.binding }
    if (Object.hasOwn(params, "early_cycle_threshold")) params.early_cycle_threshold = config.early_cycles
    if (transfer) {
      for (const field of ["eval_cycle_min", "eval_cycle_max", "seq_len"]) {
        const value = params[field]
        if (typeof value === "number" && value > config.early_cycles) params[field] = config.early_cycles
      }
    }
    if (!evaluation && Object.hasOwn(params, "batch_size")) params.batch_size = config.batch_size
    values.push(["datafactory", { type: factory.type, params }])
    if (validate) values.push(["validate.type", validate])
  }
  return updateYaml(text, () => values)
}

/** 用一次运行归档的训练权重评估一个划分。模型结构和观察窗口沿用该次运行。 */
export function weightYaml(
  part: Partition,
  run: SourceModel,
  weight: WeightRef,
  role: EvaluationRole,
  name: string,
  single = false,
) {
  const text = yamlFor(
    {
      ...run.config,
      device: "auto",
      dataset_version_id: part.versionId,
      split_id: part.id,
      evaluation_role: role,
      weight_run_id: run.id,
      pretrain_path: checkpointPath(run.id, !!run.imported),
      checkpoint: weight.name,
      model_sha256: weight.digest,
    },
    part,
    name,
  )
  if (!single) return text
  const factory = run.config.platform?.factory
  return updateYaml(text, () => {
    const changes: Change[] = [["datafactory.params.batch_size", 1]]
    if (!factory || factory.capabilities?.includes("viq")) {
      changes.push(
        ["datafactory.params.eval_cycle_min", run.config.early_cycles],
        ["datafactory.params.eval_cycle_max", run.config.early_cycles],
      )
    }
    return changes
  })
}

export function onnxYaml(
  part: Partition,
  asset: EvaluationAsset,
  role: EvaluationRole,
  name: string,
  device: DeploymentTarget,
) {
  const { shape } = asset.manifest
  return updateYaml(exampleText("onnx"), () => [
    ["mate.experiment", name],
    ["mate.device", device === "cuda" ? "auto" : "cpu"],
    ["mate.pretrain_path", onnxPath(asset.id)],
    ["mate.evaluation_role", role],
    ["datafactory.params.dataset", part.binding],
    ["datafactory.params.early_cycle_threshold", shape[1]],
    ["datafactory.params.charge_discharge_len", pointsPerCycle(shape)],
    ...metricValues(asset.metrics),
  ])
}

/** 迁移实验沿用源模型的网络和观察窗口，一份配置对应一种微调方式。 */
export function transferYaml(
  source: SourceModel,
  weight: WeightRef,
  target: Partition,
  name: string,
  method: Strategy,
  cutoff = source.config.early_cycles,
) {
  return yamlFor(
    {
      ...source.config,
      device: "auto",
      dataset_version_id: target.versionId,
      split_id: target.id,
      source_run_id: source.id,
      pretrain_path: checkpointPath(source.id, !!source.imported),
      source_cycles: source.config.early_cycles,
      early_cycles: cutoff,
      source_checkpoint: weight.name,
      source_sha256: weight.digest,
      transfer_strategies: [method],
      head_epochs: method === "staged" ? Math.min(initialHeadEpochs(source.config.model), source.config.epochs) : 0,
      seed_repeats: defaultSeedRepeats,
    },
    target,
    name,
  )
}
