import { isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument, visit } from "yaml"
import type { Registry } from "../http/components"
import {
  type ExperimentConfig,
  isOnnx,
  isWeightEvaluation,
  modelCatalog,
  models,
  type NumericKey,
  numberFields,
  numericKeys,
  type TrainingConfig,
} from "../http/experiments"
import type { FederationOptions } from "../http/federation"
import { strategies, type TransferOptions } from "../http/transfer"
import { record } from "./components/catalog"
import { compile, type ResolveSplit } from "./components/compile"
import { clientSplits, isFederated } from "./federation"
import { strategyName, validateParameters } from "./strategies"
import { isTransfer, maxSeedRepeats } from "./transfer"

export interface Problem {
  line: number
  column: number
  message: string
}
export type Field =
  | "weight_run_id"
  | "checkpoint"
  | "evaluation_role"
  | keyof FederationOptions
  | Exclude<keyof TrainingConfig, "metrics" | "components" | "extensions">
  | keyof TransferOptions
  | "model_asset_id"
  | "model_sha256"
const common: Field[] = ["schema_version", "dataset_version_id", "split_id", "target_task_type", "model", "device"]
const training: Field[] = [...common, ...numericKeys]
const federation: Field[] = [
  ...training,
  "federated_strategy",
  "strategy_parameters",
  "additional_splits",
  "local_epochs",
  "client_names",
]
const transfer: Field[] = [
  ...training,
  "source_run_id",
  "source_cycles",
  "source_checkpoint",
  "source_sha256",
  "transfer_strategies",
  "target_train_sizes",
  "head_epochs",
  "seed_repeats",
]
const evaluation: Field[] = [...common, "evaluation_role", "model_sha256", "early_cycles", "points_per_cycle"]
const inference: Field[] = [...evaluation, "model_asset_id"]
const weights: Field[] = [...evaluation, "weight_run_id", "checkpoint"]

/** Shared by validation and Monaco, including while a user is editing an incomplete document. */
export function configFields(model: unknown, has: (key: Field) => boolean): readonly Field[] {
  if (model === "ONNX" || has("model_asset_id")) return inference
  if (has("weight_run_id") || has("checkpoint")) return weights
  if (has("source_run_id") || has("transfer_strategies")) return transfer
  if (has("federated_strategy") || has("additional_splits")) return federation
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
    case "federated_strategy":
      if (!strategyName(value)) return "请选择 FedAvg、FedProx、FedOpt 或 SCAFFOLD。"
      break
    case "strategy_parameters":
      if (!record(value)) return "请使用键值映射填写聚合策略参数。"
      break
    case "additional_splits":
      if (
        !Array.isArray(value) ||
        value.length < 1 ||
        value.length > 7 ||
        value.some((v) => typeof v !== "string" || !/^[a-f0-9-]{36}$/.test(v))
      )
        return "请为附加客户端选择 1 至 7 份数据库中已有的划分。"
      break
    case "client_names":
      if (
        !Array.isArray(value) ||
        value.some((name) => typeof name !== "string" || !name.trim() || name.length > 48 || /\p{Cc}/u.test(name))
      )
        return "每个客户端需要 1 至 48 个可见字符的名称。"
      if (new Set(value.map((v) => v.trim())).size !== value.length) return "同一模拟中的客户端名称不能重复。"
      break
    case "local_epochs":
      if (!Number.isInteger(value) || typeof value !== "number" || value < 1 || value > 20)
        return "本地训练轮数应为 1 至 20 的整数。"
      break
    case "source_cycles":
      return numericIssue("early_cycles", value) ? "源模型记录数应为 1 至 200 的整数。" : undefined
    case "evaluation_role":
      if (value !== "test" && value !== "validation") return "评估组请使用 validation 或 test。"
      break
    case "checkpoint":
    case "source_checkpoint":
      if (value !== "best.npz" && value !== "last.npz") return "请选择已归档的最佳或末轮权重。"
      break
    case "seed_repeats":
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > maxSeedRepeats)
        return `训练种子数应为 1 至 ${maxSeedRepeats} 的整数。`
      break
    case "head_epochs":
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value >= 500)
        return "预测头预训练轮数应为 0 至 499。"
      break
    case "target_train_sizes":
      if (
        !Array.isArray(value) ||
        !value.length ||
        value.length > 5 ||
        new Set(value).size !== value.length ||
        value.some((v) => !Number.isInteger(v) || v <= 0 || v > 100000)
      )
        return "请提供 1 至 5 个互不重复的正整数作为目标训练电芯数。"
      break
    case "transfer_strategies":
      if (
        !Array.isArray(value) ||
        !value.length ||
        new Set(value).size !== value.length ||
        value.some((v) => !strategies.includes(v))
      )
        return "请在 head、full 和 staged 中选择至少一种策略，不可重复。"
      break
    case "weight_run_id":
    case "source_run_id":
    case "model_asset_id":
      if (typeof value !== "string" || !/^[0-9a-f-]{36}$/.test(value)) return "请选择已有模型。"
      break
    case "source_sha256":
    case "model_sha256":
      if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) return "模型摘要无效。"
      break
    case "dataset_version_id":
    case "split_id":
      if (typeof value !== "string" || !/^[0-9a-f-]{36}$/.test(value)) return "请选择已保存的数据集和划分。"
      break
    case "target_task_type":
      if (value !== "eol") return "当前支持的预测目标为 eol。"
      break
    case "device":
      if (typeof value !== "string" || !/^(cpu|auto|cuda:(0|[1-9]\d?))$/.test(value))
        return "训练使用 auto 或 cuda:0 等可见编号。ONNX 使用 cpu。"
      break
    case "model":
      if (value !== "ONNX" && !models.some((model) => model === value)) return `请选择 ${models.join("、")} 或 ONNX。`
      break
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
}

export function parseConfig(text: string, resolve?: ResolveSplit, registry?: Registry): ConfigResult {
  const problems: Problem[] = []
  const notes: Problem[] = []
  const lines = new LineCounter()
  const mark = (offset: number, message: string, list = problems) => {
    const { line, col } = lines.linePos(offset)
    list.push({ line, column: col, message })
  }
  try {
    if (!text.length || text.length > 16384) throw new Error()
    const doc = parseDocument(text, { lineCounter: lines, prettyErrors: false })
    for (const problem of [...doc.errors, ...doc.warnings]) mark(problem.pos[0], problem.message)
    if (problems.length) return { problems, notes }
    if (!isMap(doc.contents)) throw new Error()
    visit(doc, (_, node, path) => {
      if (isAlias(node) || ((isMap(node) || isSeq(node) || isScalar(node)) && (node.anchor || node.tag))) {
        mark(node.range?.[0] ?? 0, "请用带引号的 @名称 引用参数或组件，不支持 YAML 标签、锚点和别名。")
        return visit.BREAK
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
    const problem = (path: string, message: string) => mark(offset(path), message)
    const legacy = Object.hasOwn(raw, "schema_version") && !raw.mate && !raw.task
    const result = legacy
      ? { output: raw, name: undefined, sourcePaths: {} as Record<string, string> }
      : compile(raw, resolve, problem, (path, message) => mark(offset(path), message, notes), registry)
    const { output, sourcePaths, name } = result
    const status = { problems, notes, legacy, name }
    const fieldIssue = (key: Field, message: string) => problem(sourcePaths[key] ?? key, message)
    const keys = configFields(output.model, (key) => Object.hasOwn(output, key))
    if (legacy)
      for (const key of Object.keys(output)) {
        if (!keys.includes(key as Field)) problem(key, `未知配置项 ${key.slice(0, 60)}。`)
      }
    if (problems.length) return status
    for (const key of keys) {
      if (!legacy && !resolve && key === "dataset_version_id") continue
      if (!legacy && key === "model" && record(output.extensions) && output.extensions.model) continue
      if (
        ((key === "evaluation_role" && keys === inference) ||
          key === "client_names" ||
          key === "strategy_parameters" ||
          key === "seed_repeats" ||
          key === "source_cycles") &&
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
    if (keys === federation) output.federated_strategy = strategyName(output.federated_strategy)
    const config = output as ExperimentConfig
    if (keys === inference && config.model !== "ONNX") {
      fieldIssue("model", "ONNX 资源需要使用 ONNX 模型。")
      return status
    }
    if (config.model !== "ONNX" && config.device === "cpu") {
      fieldIssue("device", "PyTorch 任务需要 NVIDIA 显卡。请将设备改为 auto 或 cuda:0 等可见编号。")
      return status
    }
    if (isWeightEvaluation(config)) return { ...status, config }
    if (isOnnx(config)) {
      if (config.device !== "cpu") fieldIssue("device", "ONNX 推理目前使用 cpu。")
      return problems.length ? status : { ...status, config }
    }
    if (isFederated(config)) {
      const path = sourcePaths.strategy_parameters ?? "strategy_parameters"
      validateParameters(config.federated_strategy, config.strategy_parameters ?? {}, (key, message) =>
        problem(`${path}.${key}`, message),
      )
      const ids = clientSplits(config)
      if (config.client_names && config.client_names.length !== ids.length)
        fieldIssue("client_names", "请为每个客户端分配名称。")
      if (ids.length !== new Set(ids).size) fieldIssue("additional_splits", "同一划分不能分给多个客户端。")
    }
    if (isTransfer(config)) {
      if (config.source_cycles !== undefined && config.early_cycles > config.source_cycles)
        fieldIssue("early_cycles", `观察窗口不能超过源模型的 ${config.source_cycles} 条记录。`)
      if (config.seed + (config.seed_repeats ?? 1) - 1 > numberFields.seed.max)
        fieldIssue("seed_repeats", `最后一个种子不能超过 ${numberFields.seed.max}，请调低起始种子。`)
      const staged = config.transfer_strategies.includes("staged")
      if (staged && (config.head_epochs < 1 || config.head_epochs >= config.epochs))
        fieldIssue("head_epochs", "分阶段微调时，预测头轮数至少为 1 且小于总轮数。")
      if (!staged && config.head_epochs !== 0)
        fieldIssue("head_epochs", "未启用分阶段微调，请将预测头预训练轮数设为 0。")
    }
    if (modelCatalog[config.model]?.attention && config.width % config.attention_heads !== 0)
      fieldIssue("attention_heads", "隐藏维度必须能被注意力头数整除。")
    if (config.mc_samples && (!config.dropout || config.mc_samples < 10))
      fieldIssue("mc_samples", "随机前向至少需要 10 次且 Dropout 大于零，设为 0 可关闭。")
    return problems.length ? status : { ...status, config }
  } catch {
    return { problems: [{ line: 1, column: 1, message: "请提供有效的 YAML 配置，最多 16,384 个字符。" }], notes }
  }
}
