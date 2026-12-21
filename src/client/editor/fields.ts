import type { Schema } from "@cfworker/json-schema"
import {
  channelMismatch,
  componentScopes,
  definition,
  definitions,
  federationIssue,
  onnxOnly,
} from "../../contracts/compute/components/catalog"
import { constraintText } from "../../contracts/compute/components/schema"
import { onnxHint, referenceHint } from "../../contracts/compute/references"
import { parameterHints } from "../../contracts/compute/strategies"
import { transferFields } from "../../contracts/compute/transfer"
import type { Registry } from "../../contracts/http/components"
import { predictionTarget } from "../../contracts/http/datasets"
import { type NumericKey, numberFields } from "../../contracts/http/experiments"
import { clientLimit, simulationStrategies } from "../../contracts/http/federation"
import { type Entries, normalizePath } from "./yamlFields"

// These constraints are specific to workbench execution, beyond the Python constructor signature.
const numeric: Record<string, NumericKey> = {
  "mate.seed": "seed",
  "mate.epochs": "epochs",
  "mate.federation.rounds": "epochs",
  "mate.lr": "learning_rate",
  "datafactory.params.batch_size": "batch_size",
  "datafactory.params.early_cycle_threshold": "early_cycles",
  "datafactory.params.charge_discharge_len": "points_per_cycle",
  "model.params.early_cycle_threshold": "early_cycles",
  "model.params.charge_discharge_length": "points_per_cycle",
  "optimizers.params.lr": "learning_rate",
  "schedulers.params.max_lr": "learning_rate",
  "schedulers.params.train_epochs": "epochs",
}

const managed: Record<string, string> = {
  "datafactory.params.root_path": "划分的实验目录",
  "datafactory.params.split_dir": "当前划分",
  "datafactory.params.data_root": "当前数据源",
  "datafactory.params.raw_root": "当前数据源",
  "datafactory.params.cell_manifest": "所选电芯与内容摘要",
  "datafactory.params.cache_dir": "实验缓存目录",
  "datafactory.params.num_workers": "调度器分配的并发数",
}

const descriptions: Record<string, string> = {
  mate: '用 "@变量名" 在组件参数中引用这里的值。',
  "mate.experiment": "实验名称，1–80 个字符，不能包含路径。",
  "mate.device": "auto 分配空闲 GPU，cuda:N 使用指定显卡。",
  "mate.target_task_type": `预测目标为 ${predictionTarget.type}，单位为${predictionTarget.unit}。`,
  "mate.pretrain_path": referenceHint,
  "mate.federation": "单机联邦模拟，每轮按客户端分别训练，再聚合全局权重。",
  "mate.federation.rounds": "全局聚合轮数。",
  "mate.federation.strategy": simulationStrategies.join("、"),
  "mate.federation.clients": `2 至 ${clientLimit} 个客户端。每个客户端至少需要一块可用于训练的电芯。`,
  "mate.federation.clients.dataset": "选择已保存的划分。各客户端不能包含相同电芯。",
  "mate.federation.clients.name": "客户端显示名，可省略。",
  ...Object.fromEntries(Object.entries(parameterHints).map(([key, hint]) => [`mate.federation.params.${key}`, hint])),
  "mate.transfer": "BatteryLand 可选的对照设置。默认使用全部可用训练电芯和一个种子。",
  ...Object.fromEntries(
    Object.entries(transferFields).map(([key, field]) => [
      `mate.transfer.${key}`,
      `${field.description}${constraintText(field as Schema)}。`,
    ]),
  ),
  "mate.evaluation_role": "validation 使用验证组，test 使用测试组。",
  "task.params.lp_epochs": "第一阶段只训练预测头，独立计算轮数。",
  "task.params.ft_epochs": "第二阶段全量微调的轮数。",
  "runtime.params.device": '引用 "@device" 与 mate.device 保持一致。',
  "datafactory.params.dataset": "选择已保存的数据划分。",
  "datafactory.params.seq_len": "最短取样序列，单位为循环记录数。",
  "datafactory.params.weighted_loss": "按训练标签的分布调整样本权重。",
  "datafactory.params.eval_cycle_min": "最早取样的循环长度。",
  "datafactory.params.eval_cycle_max": "最晚取样的循环长度，受观察窗口限制。",
  "datafactory.params.early_cycle_threshold": "按采集顺序取前 N 条记录，跳过 EOL ≤ N 的电芯。",
  "datafactory.params.charge_discharge_len": "充电、放电各取一半，需与模型输入一致。",
  "model.params.early_cycle_threshold": "模型输入窗口。微调时保留源模型窗口，目标数据窗口可缩短。",
  "model.params.n_heads": "须能整除 d_model。",
  "optimizers.params.model": "引用 model 的名称。",
  "optimizers.params.used_parameters": "ALL 训练全部参数，也可填写参数或模块的完整路径列表。",
  "validate.params.used_metric": "键为输出名，值引用 metric 组件。",
  "others.params.monitor": "用于选取权重的验证指标输出名。",
  "others.params.patience": "连续未改善的轮数。",
}

function choicesFor(scope: string, entries: Entries, registry?: Registry) {
  const federation = entries.has("mate.federation")
  const evaluation = definition("task", entries.get("task.type")?.value, registry)?.task?.kind === "evaluate"
  const graph = onnxOnly(definition("model", entries.get("model.type")?.value, registry))
  const factory =
    federation && scope === "model" && definition("datafactory", entries.get("datafactory.type")?.value, registry)
  return definitions(scope, registry).filter(
    (c) =>
      !c.capabilities?.includes("deployment_only") &&
      (!onnxOnly(c) || evaluation) &&
      (scope !== "datafactory" || graph === onnxOnly(c)) &&
      (!graph || !["task", "validate"].includes(scope) || !!c.capabilities?.includes("onnx_evaluation")) &&
      (scope !== "task" || !!c.task) &&
      (!federation || !federationIssue(c)) &&
      (!factory || !channelMismatch(c, factory)),
  )
}

export function componentAt(path: string, entries: Entries, registry?: Registry) {
  const scope = path.split(".")[0]?.toLowerCase()
  if (!scope || !componentScopes(registry).includes(scope)) return
  const owner = path.match(/^[^.]+(?:\.\d+)?/)?.[0]
  const typePath = `${owner}.type`
  const current = entries.get(typePath)?.value
  const choices = choicesFor(scope, entries, registry)
  const component = definition(scope, current, registry)
  const parameter = component?.parameters.find((p) => path === `${owner}.params.${p.name}`)
  const bound =
    entries.has("mate.federation") && path === "datafactory.params.dataset"
      ? "联邦模拟在 clients 中逐个选择划分。"
      : managed[normalizePath(path)]
  return { scope, typePath, current, component, choices, parameter, bound }
}

export function describeField(path: string, entries: Entries, registry?: Registry) {
  const key = normalizePath(path)
  const context = componentAt(path, entries, registry)
  const { component, current, scope, parameter, bound } = context ?? {}
  const type = component?.type
  const metadata: string[] = []
  let description = descriptions[key] ?? ""
  if (onnxOnly(definition("model", entries.get("model.type")?.value, registry))) {
    if (key === "mate.pretrain_path") description = onnxHint
    if (key === "mate.device") description = "cpu 使用 CPU。支持 CUDA 的模型还可用 auto 或 cuda:N。"
  }
  if (entries.has("mate.federation")) {
    if (key === "mate.epochs") description = "每个客户端在一轮聚合中遍历本地训练集的次数。"
    if (key === "mate.device") description = "auto 由调度器分配空闲 GPU，cuda:N 指定可见显卡。"
  }
  if (scope && (key === scope || key === `${scope}.type`)) {
    if (current && !component) description = `${current} 在当前配置中不可用。`
    else if (component) {
      description = component.summary
      const required = component.parameters
        .filter((p) => p.required && !managed[`${scope}.params.${p.name}`])
        .map((p) => p.name)
      if (required.length) metadata.push(`必填参数 · ${required.join(", ")}`)
    }
  } else if (scope && key === `${scope}.name`) {
    description = '组件名称需唯一，其他组件可用 "@名称" 引用。'
  } else if (scope && key === `${scope}.params` && component) {
    description =
      [...component.parameters.map((p) => p.name), ...(component.acceptsExtraParams ? ["**kwargs"] : [])].join(", ") ||
      "无公开参数"
  } else if (scope && key.startsWith(`${scope}.params.`) && !parameter && key.split(".").length === 3) {
    description = component?.acceptsExtraParams
      ? "组件允许传入额外的关键字参数。"
      : type
        ? `${type} 未声明此参数。`
        : "请先选择组件类型。"
  }
  if (bound) {
    description = bound
    metadata.push("运行时自动设置")
  } else if (parameter) {
    if (component?.registration?.origin === "uploaded") description = ""
    if (component?.metricDisplay?.relative_tolerance === parameter.name) description = "相对误差阈值。"
    const rule = constraintText(parameter.constraint)
    if (rule && (!numeric[key] || component?.registration?.origin === "uploaded")) metadata.push(rule)
    else if (parameter.annotation) metadata.push(parameter.annotation)
    metadata.push(parameter.required ? "必填" : "可选")
    if (parameter.default !== undefined) metadata.push(`默认 ${parameter.default}`)
  }
  const field = numeric[key]
  if (field && (!context || (parameter && component?.registration?.origin !== "uploaded"))) {
    const { min, max, step, label } = numberFields[field]
    description = description || label
    metadata.push(`${min}–${max}${step === 2 ? "，偶数" : step === 1 ? "，整数" : ""}`)
  }
  return { label: key, description, range: metadata.join(" · "), context }
}
