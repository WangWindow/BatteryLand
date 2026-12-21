import { type Schema, Validator } from "@cfworker/json-schema"
import { isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument, visit } from "yaml"
import type { Registry } from "../http/components"
import { predictionTarget } from "../http/datasets"
import {
  type ExperimentConfig,
  isEvaluation,
  type NumericKey,
  numberFields,
  numericKeys,
  type TrainingConfig,
  yamlLimit,
} from "../http/experiments"
import { checkpointName } from "../http/models"
import { strategies, type TransferOptions } from "../http/transfer"
import { definition, onnxOnly, record } from "./components/catalog"
import { compile, modelFields, type ResolveSplit } from "./components/compile"
import { isTransfer, transferFields } from "./transfer"

const sizes = transferFields.target_train_sizes
const seeds = transferFields.seed_repeats
const validSizes = new Validator(sizes as Schema, "7")
const validSeeds = new Validator(seeds as Schema, "7")

export interface Problem {
  path?: string
  line: number
  column: number
  message: string
}
type TransferField = Exclude<keyof TransferOptions, "source_sha256">
export type Field =
  | "model_asset_id"
  | "weight_run_id"
  | "checkpoint"
  | "evaluation_role"
  | TransferField
  | Exclude<keyof TrainingConfig, "metrics" | "components" | "extensions" | "platform" | "mc_samples" | "pretrain_path">
const common: Field[] = ["schema_version", "dataset_version_id", "split_id", "target_task_type", "model", "device"]
const training: Field[] = [...common, ...numericKeys]
const transfer: Field[] = [
  ...training,
  "source_run_id",
  "source_cycles",
  "source_checkpoint",
  "transfer_strategies",
  "target_train_sizes",
  "head_epochs",
  "seed_repeats",
]
const evaluation: Field[] = [...common, "evaluation_role", "early_cycles", "points_per_cycle"]
const weights: Field[] = [...evaluation, "weight_run_id", "checkpoint"]
const onnx: Field[] = [...evaluation, "model_asset_id"]

/** Shared by validation and Monaco, including while a user is editing an incomplete document. */
function configFields(has: (key: Field) => boolean): readonly Field[] {
  if (has("model_asset_id")) return onnx
  if (has("weight_run_id") || has("checkpoint")) return weights
  if (has("source_run_id") || has("transfer_strategies")) return transfer
  return training
}

function numericIssue(key: NumericKey, value: unknown) {
  const { label, min, max, step } = numberFields[key]
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max)
    return `${label}应在 ${min} 到 ${max} 之间。`
  if (step >= 1 && value % step !== 0) return `${label}请使用${step === 2 ? "偶数" : "整数"}。`
}

function issue(key: Field, value: unknown) {
  switch (key) {
    case "schema_version":
      if (value !== 1) return "仅支持配置版本 1。"
      break
    case "source_cycles":
      return numericIssue("early_cycles", value)
    case "evaluation_role":
      if (value !== "test" && value !== "validation") return "评估组请使用 validation 或 test。"
      break
    case "checkpoint":
    case "source_checkpoint":
      // 平台把权重保存在实验目录的 checkpoint/ 里，评估和微调都读取这一份
      if (value !== checkpointName) return `请选择 DeepPlatform 保存的 ${checkpointName} 权重目录。`
      break
    case "seed_repeats":
      if (!validSeeds.validate(value).valid) return `训练种子数应为 ${seeds.minimum} 至 ${seeds.maximum} 的整数。`
      break
    case "head_epochs":
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > numberFields.epochs.max)
        return `预测头训练轮数应为 0 至 ${numberFields.epochs.max}。`
      break
    case "target_train_sizes":
      if (!validSizes.validate(value).valid)
        return `目标训练电芯数应为 ${sizes.minItems} 至 ${sizes.maxItems} 个不同的整数，每个在 ${sizes.items.minimum} 至 ${sizes.items.maximum} 之间。`
      break
    case "transfer_strategies":
      if (
        !Array.isArray(value) ||
        !value.length ||
        new Set(value).size !== value.length ||
        value.some((v) => !strategies.includes(v))
      )
        return `请在 ${strategies.join("、")} 中选择至少一种策略，不可重复。`
      break
    case "model_asset_id":
    case "weight_run_id":
    case "source_run_id":
      if (typeof value !== "string" || !/^[0-9a-f-]{36}$/.test(value)) return "请选择已有模型。"
      break
    case "dataset_version_id":
    case "split_id":
      if (typeof value !== "string" || !/^[0-9a-f-]{36}$/.test(value)) return "请选择已保存的数据集和划分。"
      break
    case "target_task_type":
      if (value !== predictionTarget.type) return `当前支持的预测目标为 ${predictionTarget.type}。`
      break
    case "device":
      if (typeof value !== "string" || !/^(auto|cuda:(0|[1-9]\d*))$/.test(value))
        return "工作台实验使用 CUDA，请选择 auto 或 cuda:N。"
      break
    case "model": {
      const model = definition("model", value)
      if (!model || onnxOnly(model) || model.capabilities?.includes("deployment_only"))
        return "请选择 DeepPlatform 可训练的模型。"
      break
    }
    default:
      return numericIssue(key, value)
  }
}

interface ConfigResult {
  config?: ExperimentConfig
  problems: Problem[]
  notes: Problem[]
  name?: string
  legacy?: boolean
  legacyEnvelope?: boolean
}

export function parseConfig(text: string, resolve?: ResolveSplit, registry?: Registry): ConfigResult {
  const problems: Problem[] = []
  const notes: Problem[] = []
  const lines = new LineCounter()
  const mark = (offset: number, message: string, list = problems, path?: string) => {
    const { line, col } = lines.linePos(offset)
    list.push({ line, column: col, message, path })
  }
  try {
    if (!text.length || text.length > yamlLimit) throw new Error()
    const doc = parseDocument(text, { lineCounter: lines, prettyErrors: false })
    for (const problem of [...doc.errors, ...doc.warnings]) mark(problem.pos[0], problem.message)
    if (problems.length) return { problems, notes }
    if (!isMap(doc.contents)) throw new Error()
    visit(doc, (_, node, path) => {
      if (isAlias(node) || ((isMap(node) || isSeq(node) || isScalar(node)) && (node.anchor || node.tag))) {
        mark(node.range?.[0] ?? 0, "请用带引号的 @名称 引用参数或组件，不支持 YAML 标签、锚点和别名。")
        return visit.BREAK
      }
      if (isScalar(node) && typeof node.value === "number" && !Number.isFinite(node.value)) {
        mark(node.range?.[0] ?? 0, "请填写有限数值。")
        return
      }
      if (path.length > 38) {
        mark(0, "配置层级过深。")
        return visit.BREAK
      }
      if (isMap(node))
        for (const item of node.items) {
          const key = item.key
          if (
            !isScalar(key) ||
            typeof key.value !== "string" ||
            !key.value.trim() ||
            ["__proto__", "constructor", "prototype"].includes(key.value)
          ) {
            mark(node.range?.[0] ?? 0, "请使用有效的文本键名。")
            return visit.BREAK
          }
        }
    })
    if (problems.length) return { problems, notes }
    const raw: unknown = doc.toJS({ maxAliasCount: 0 })
    if (!record(raw)) throw new Error()
    const offset = (path: string) => {
      const tokens = path.split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : p))
      while (tokens.length) {
        const node = doc.getIn(tokens, true)
        if (isScalar(node) || isSeq(node) || isMap(node)) return node.range?.[0] ?? 0
        tokens.pop()
      }
      return 0
    }
    const problem = (path: string, message: string) => mark(offset(path), message, problems, path)
    const legacy = Object.hasOwn(raw, "schema_version") && !raw.mate && !raw.task
    if (legacy && Object.hasOwn(raw, "model_asset_id")) {
      problem("model_asset_id", "旧版 ONNX 配置缺少输入清单，请从模型库重新创建评估实验。")
      return { problems, notes, legacy }
    }
    if (!legacy && record(raw.batteryland)) {
      problem(
        "batteryland",
        "旧版配置无法自动转换。请核对数据划分和权重，在新实验中用 datafactory.params.dataset 和 mate.pretrain_path 指定来源。",
      )
      return { problems, notes, legacyEnvelope: true }
    }
    const result = legacy
      ? { output: raw, name: undefined, sourcePaths: {} as Record<string, string> }
      : compile(raw, resolve, problem, (path, message) => mark(offset(path), message, notes), registry)
    const { output, sourcePaths, name } = result
    const status = { problems, notes, legacy, name }
    const fieldIssue = (key: Field, message: string) => problem(sourcePaths[key] ?? key, message)
    const keys = configFields((key) => Object.hasOwn(output, key))
    if (legacy)
      for (const key of Object.keys(output)) {
        if (!keys.includes(key as Field)) problem(key, `未知配置项 ${key.slice(0, 60)}。`)
      }
    if (problems.length) return status
    for (const key of keys) {
      if (!legacy && !resolve && (key === "dataset_version_id" || key === "split_id")) continue
      // The component registry has already validated the model in DeepPlatform YAML.
      if (!legacy && (key === "model" || Object.hasOwn(modelFields, key))) continue
      if (!legacy && key === "device" && keys === onnx && output.device === "cpu") continue
      if (
        (key === "evaluation_role" ||
          key === "seed_repeats" ||
          key === "source_cycles" ||
          key === "target_train_sizes") &&
        output[key] === undefined
      )
        continue
      if (output[key] === undefined) fieldIssue(key, `缺少参数 ${sourcePaths[key] ?? key}。`)
      else {
        const message = issue(key, output[key])
        if (message) fieldIssue(key, message)
      }
    }
    if (problems.length) return status
    const config = output as ExperimentConfig
    if (isEvaluation(config)) return { ...status, config }
    if (isTransfer(config)) {
      if (config.source_cycles !== undefined && config.early_cycles > config.source_cycles)
        fieldIssue("early_cycles", `观察窗口不能超过源模型的 ${config.source_cycles} 条记录。`)
      if (config.seed + (config.seed_repeats ?? seeds.default) - 1 > numberFields.seed.max)
        fieldIssue("seed_repeats", `最后一个种子不能超过 ${numberFields.seed.max}，请调低起始种子。`)
      const staged = config.transfer_strategies.includes("staged")
      if (staged && config.head_epochs < 1) fieldIssue("head_epochs", "预测头训练轮数至少为 1。")
      if (!staged && config.head_epochs !== 0)
        fieldIssue("head_epochs", "未启用分阶段微调，请将预测头预训练轮数设为 0。")
    }
    if (
      definition("model", config.model, registry)?.capabilities?.includes("cycle_embedding") &&
      definition("model", config.model, registry)?.parameters.some((p) => p.name === "n_heads") &&
      config.width < config.attention_heads
    )
      fieldIssue("attention_heads", "注意力头数不能超过隐藏维度。")
    return problems.length ? status : { ...status, config }
  } catch {
    return {
      problems: [
        { line: 1, column: 1, message: `请提供有效的 YAML 配置，最多 ${yamlLimit.toLocaleString()} 个字符。` },
      ],
      notes,
    }
  }
}
