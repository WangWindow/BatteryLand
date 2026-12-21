import type { Extensions, Registry } from "../../http/components"
import { predictionTarget } from "../../http/datasets"
import { type EarlyStop, type MetricSpec, numberFields, type TrainingComponents } from "../../http/experiments"
import { onnxHint, parseOnnxReference, parseReference, referenceHint } from "../references"
import { transferFields } from "../transfer"
import { channelMismatch, federationIssue, onnxOnly, readComponents, record, type Source, type Warn } from "./catalog"
import { compileFederation } from "./federation"
import { factoryBindings } from "./schema"

export type ResolveSplit = (
  binding: string,
) => { id: string; versionId: string; split: number; dataset?: string } | undefined

/** Convert a DeepPlatform config into a worker request. Keep the source paths for diagnostics. */
export function compile(
  raw: Source,
  resolve: ResolveSplit | undefined,
  problem: Warn,
  note: Warn,
  registry?: Registry,
) {
  function mapping(value: unknown, path: string, fields?: string[]): Source {
    if (!record(value)) {
      problem(path, `${path} 需要键值映射。`)
      return {}
    }
    if (fields)
      for (const key of Object.keys(value)) {
        if (!fields.includes(key)) problem(`${path}.${key}`, `未知配置项 ${path}.${key}。`)
      }
    return value
  }
  const mate = mapping(raw.mate, "mate")
  const { entries, primary, named, metrics } = readComponents(raw, mate, problem, registry)
  const task = primary("task", true)
  const spec = task?.definition?.task
  if (task && !spec)
    problem("task.type", `${task.type} 未接入工作台的训练、评估或迁移流程。请使用与实验流程匹配的任务。`)
  const evaluating = spec?.kind === "evaluate"
  const staged = !!spec?.staged
  const transfer = spec?.kind === "transfer"
  const factory = primary("datafactory", true)
  const model = primary("model", true)
  const onnx = onnxOnly(model?.definition)
  if (onnx && (!evaluating || !task?.definition?.capabilities?.includes("onnx_evaluation") || mate.federation))
    problem("task.type", "ONNX 模型需要支持 ONNX 的普通评估任务。")
  if (factory && onnx !== onnxOnly(factory.definition))
    problem(`${factory.path}.type`, onnx ? "请选择按 ONNX 清单读取电芯的数据工厂。" : "此数据工厂只用于 ONNX 评估。")
  if (onnx && !primary("validate")?.definition?.capabilities?.includes("onnx_evaluation"))
    problem("validate.type", "请选择支持直接按 EOL 圈数评分的验证组件。")
  const factoryPath = `${factory?.path ?? "datafactory"}.params`
  const modelPath = `${model?.path ?? "model"}.params`

  const name = typeof mate.experiment === "string" ? mate.experiment.trim() : ""
  if (!name || name.length > 80 || /\p{Cc}/u.test(name)) problem("mate.experiment", "请填写 1 至 80 个字符的实验名称。")
  else if (name !== mate.experiment) problem("mate.experiment", "实验名称首尾不能有空白。")
  else if (/[\\/]/.test(name) || name === "." || name === "..")
    problem("mate.experiment", "实验名称是平台实验目录的一部分，不能包含路径。")
  const sourcePaths: Record<string, string> = {}
  const output: Source = { schema_version: 1 }
  const variable = (value: unknown) =>
    typeof value === "string" && value.startsWith("@") && Object.hasOwn(mate, value.slice(1))
      ? value.slice(1)
      : undefined
  function read(value: unknown) {
    const key = variable(value)
    return key ? mate[key] : value
  }
  const extensions: Extensions = Object.create(null)
  function resolveParam(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(resolveParam)
    if (record(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveParam(v)]))
    // DeepPlatform resolves component references in the original YAML, including nested lists.
    return read(value)
  }
  for (const [scope, items] of entries) {
    for (const [index, item] of items.entries()) {
      if (item.registration?.origin !== "uploaded") continue
      const params = Object.fromEntries(Object.entries(item.params).map(([k, v]) => [k, resolveParam(v)]))
      const key = primary(scope) === item ? scope : `${scope}.${index}`
      extensions[key] = {
        type: item.type,
        digest: item.registration.digest,
        params,
        ...(key !== scope && { scope }),
      }
    }
  }
  if (Object.keys(extensions).length) output.extensions = extensions
  if (factory?.definition && model) {
    const mismatch = model.definition && channelMismatch(model.definition, factory.definition)
    if (mismatch) problem(`${factory.path}.type`, mismatch)
    const params = Object.fromEntries(
      Object.entries(factory.params).filter(([key]) => key !== "dataset" && !factoryBindings.includes(key)),
    )
    output.platform = {
      task: task?.type,
      factory: {
        type: factory.type,
        params: resolveParam(params),
        preprocessing: factory.definition.preprocessing,
        channels: factory.definition.channels,
        capabilities: factory.definition.capabilities,
        inputs: factory.definition.acceptsExtraParams ? undefined : factory.definition.parameters.map((p) => p.name),
      },
      modelParams: resolveParam(model.params),
      headParameters: model.definition?.headParameters,
      shortWindow: !!model.definition?.capabilities?.includes("short_window"),
      validate: primary("validate")?.type,
    }
  }
  function bind(field: string, path: string, value: unknown) {
    const key = variable(value)
    sourcePaths[field] = key ? `mate.${key}` : path
    output[field] = read(value)
  }
  // auto 由调度器选择一张空闲显卡，cuda:N 指定工作台可见编号为 N 的显卡
  bind("device", "mate.device", mate.device)
  bind("target_task_type", "mate.target_task_type", mate.target_task_type ?? predictionTarget.type)
  bind("model", "model.type", model?.type)

  const federation = compileFederation(mate, resolve, problem)
  if (federation) {
    for (const item of [task, model, factory, primary("validate", true)]) {
      if (!item?.definition) continue
      const issue = federationIssue(item.definition)
      if (issue) problem(`${item.path}.type`, issue)
    }
    if (factory?.params.dataset !== undefined)
      problem(`${factoryPath}.dataset`, "请在联邦客户端中选择划分，移除此处的 dataset。")
  }
  const dataset = factory?.params.dataset
  const part = federation
    ? federation.primary
    : typeof dataset === "string" && dataset.trim()
      ? resolve?.(dataset.trim())
      : undefined
  if (!federation && (typeof dataset !== "string" || !dataset.trim()))
    problem(`${factoryPath}.dataset`, "请填写已保存划分的名称，可在上方选择划分。")
  else if (!federation && resolve && !part)
    problem(`${factoryPath}.dataset`, `划分 ${dataset} 不存在或已删除，请重新选择本机划分。`)
  bind("split_id", `${factoryPath}.dataset`, part?.id)
  bind("dataset_version_id", `${factoryPath}.dataset`, part?.versionId)

  const runtime = primary("runtime", false, "accelerator")
  if (runtime?.params.device !== undefined && read(runtime.params.device) !== mate.device)
    problem(`${runtime.path}.params.device`, '运行设备与 mate.device 不一致，可使用 "@device"。')
  const reference = onnx ? undefined : parseReference(mate.pretrain_path)
  if (onnx) {
    const id = parseOnnxReference(mate.pretrain_path)
    if (!id) problem("mate.pretrain_path", `请选择模型库中的 ONNX 模型，格式为 ${onnxHint}。`)
    else bind("model_asset_id", "mate.pretrain_path", id)
  } else if (evaluating || transfer) {
    if (!reference) problem("mate.pretrain_path", `请选择训练权重，格式为 ${referenceHint}。`)
  } else if (mate.pretrain_path !== undefined) problem("mate.pretrain_path", "只有评估和微调任务读取已有权重。")
  if (reference) {
    // 摘要不在配置里：服务端按这里的编号从持久目录的记录补全。
    output.pretrain_path = reference.path
    if (transfer) {
      output.source_run_id = reference.id
      output.source_checkpoint = reference.file
    } else {
      output.weight_run_id = reference.id
      output.checkpoint = reference.file
    }
  }

  const data = factory?.params ?? {}
  const network = model?.params ?? {}
  const value = (key: string) => read(data[key])
  const modelCycles = network.early_cycle_threshold ?? defaultNumber(model, "early_cycle_threshold")
  const modelPoints = network.charge_discharge_length ?? defaultNumber(model, "charge_discharge_length")
  const threshold = data.early_cycle_threshold ?? defaultNumber(factory, "early_cycle_threshold") ?? modelCycles
  const points =
    data.charge_discharge_len ??
    factory?.definition?.pointsPerCycle ??
    defaultNumber(factory, "charge_discharge_len") ??
    modelPoints
  bind("early_cycles", `${factoryPath}.early_cycle_threshold`, threshold)
  bind("points_per_cycle", `${factoryPath}.charge_discharge_len`, points)
  if (modelPoints !== undefined && read(modelPoints) !== output.points_per_cycle)
    problem(
      `${modelPath}.charge_discharge_length`,
      `模型每圈 ${read(modelPoints)} 点，数据工厂每圈 ${output.points_per_cycle} 点。请统一采样点数。`,
    )
  if (!transfer && !evaluating && modelCycles !== undefined && read(modelCycles) !== output.early_cycles)
    problem(
      `${modelPath}.early_cycle_threshold`,
      `模型观察窗口为 ${read(modelCycles)} 圈，数据工厂为 ${output.early_cycles} 圈。请统一观察窗口。`,
    )
  if (factory?.definition?.capabilities?.includes("viq")) {
    const start = value("eval_cycle_min")
    const end = value("eval_cycle_max")
    const length = value("seq_len")
    if (typeof start === "number" && typeof end === "number" && start > end)
      problem(`${factoryPath}.eval_cycle_min`, "起始循环不能超过结束循环。")
    const limit = typeof output.early_cycles === "number" ? output.early_cycles : Infinity
    if (typeof start === "number" && start > limit) problem(`${factoryPath}.eval_cycle_min`, "起始循环超出观察窗口。")
    if (typeof length === "number" && length > Math.min(limit, typeof end === "number" ? end : Infinity))
      problem(`${factoryPath}.seq_len`, "最短序列长度超出可用循环范围。")
  }
  if (data.root_path !== undefined || data.num_workers !== undefined)
    note(factoryPath, "运行时由划分指定 root_path，由调度器分配 num_workers。")
  if (!evaluating) {
    bind("epochs", "mate.epochs", mate.epochs)
    if (staged && (read(task?.params.ft_epochs) ?? defaultNumber(task, "ft_epochs")) !== output.epochs)
      problem("task.params.ft_epochs", '全量微调轮数应与 mate.epochs 一致，可引用 "@epochs"。')
  }

  if (evaluating) {
    bind("evaluation_role", "mate.evaluation_role", mate.evaluation_role ?? "test")
    for (const scope of ["optimizers", "schedulers", "loss", "others", "hook"] as const)
      if (entries.get(scope)?.length) note(scope, "评估不执行训练，此组件在评估中不使用。")
  }
  if (transfer) {
    const options =
      mate.transfer === undefined ? {} : mapping(mate.transfer, "mate.transfer", Object.keys(transferFields))
    bind("source_cycles", `${modelPath}.early_cycle_threshold`, modelCycles ?? threshold)
    bind("target_train_sizes", "mate.transfer.target_train_sizes", options.target_train_sizes)
    bind(
      "seed_repeats",
      "mate.transfer.seed_repeats",
      options.seed_repeats === undefined ? transferFields.seed_repeats.default : options.seed_repeats,
    )
    // 分阶段微调先训练预测头再全量微调，单阶段微调由优化器参数决定。
    const optimizer = staged ? named("optimizers", "optimizer_FT") : primary("optimizers", false, "optimizer")
    const head = model?.definition?.headParameters
    const selected = staged ? named("optimizers", "optimizer_LP") : optimizer
    const used = read(selected?.params.used_parameters)
    const full = typeof used === "string" && used.toUpperCase() === "ALL"
    const headOnly =
      head && Array.isArray(used) && head.length === used.length && head.every((name) => used.includes(name))
    const strategy = staged ? "staged" : full || used == null ? "full" : headOnly ? "head" : undefined
    if ((staged && !headOnly) || !strategy)
      problem(
        `${selected?.path ?? "optimizers"}.params.used_parameters`,
        head
          ? `${staged ? "" : "全量微调用 ALL，"}预测头请选择 ${JSON.stringify(head)}。`
          : "当前模型未声明预测头，请使用全量微调。",
      )
    if (staged && String(read(optimizer?.params.used_parameters)).toUpperCase() !== "ALL")
      problem(`${optimizer?.path ?? "optimizers"}.params.used_parameters`, "全量微调阶段请使用 ALL。")
    bind(
      "transfer_strategies",
      staged ? "task.type" : `${optimizer?.path ?? "optimizers"}.params.used_parameters`,
      strategy ? [strategy] : [],
    )
    bind(
      "head_epochs",
      staged ? "task.params.lp_epochs" : "task.type",
      staged ? (read(task?.params.lp_epochs) ?? defaultNumber(task, "lp_epochs")) : 0,
    )
  }
  if (!evaluating) {
    bind("seed", "mate.seed", mate.seed)
    bind("batch_size", `${factoryPath}.batch_size`, data.batch_size ?? defaultNumber(factory, "batch_size"))
    for (const [field, param] of Object.entries(modelFields)) {
      const fallback = defaultNumber(model, param) ?? numberFields[field as keyof typeof modelFields].initial
      bind(field, `${modelPath}.${param}`, network[param] ?? fallback)
    }
    if (
      transfer &&
      output.source_cycles !== output.early_cycles &&
      !model?.definition?.capabilities?.includes("short_window")
    )
      problem(`${factoryPath}.early_cycle_threshold`, "当前模型需保留源网络的完整观察窗口。")
    const components = training({
      primary,
      named,
      read,
      problem,
      output,
      bind,
      modelName: model?.name,
      defaultRate: mate.lr ?? numberFields.learning_rate.initial,
      staged,
    })
    const loss = primary("loss")
    if (loss && Object.keys(loss.params).length) components.lossParams = resolveParam(loss.params) as Source
    output.components = components
  }

  const declared = new Map<string, MetricSpec>()
  for (const item of metrics) {
    const type = item.type.toLowerCase()
    const params = resolveParam(item.params) as Source
    declared.set(item.name, {
      name: item.name,
      type,
      display: item.definition?.metricDisplay,
      ...(Object.keys(params).length && { params }),
    })
  }
  const validate = primary("validate")
  const logTarget = factory?.definition?.capabilities?.includes("log_eol") && value("log_eol") === true
  if (validate?.definition && !!logTarget !== !!validate.definition.capabilities?.includes("log_eol"))
    problem(`${validate.path}.type`, `请选择支持 ${logTarget ? "log(EOL)" : "EOL"} 的验证组件。`)
  const path = `${validate?.path ?? "validate"}.params.used_metric`
  const used = validate?.params.used_metric === undefined ? {} : mapping(validate.params.used_metric, path)
  const selected: MetricSpec[] = []
  for (const [name, ref] of Object.entries(used)) {
    const spec = typeof ref === "string" && ref.startsWith("@") ? declared.get(ref.slice(1)) : undefined
    if (!spec) problem(`${path}.${name}`, "请引用已声明的指标组件。")
    else if (!name.trim()) problem(path, "指标名称不能为空。")
    else if (federation && name === "loss") problem(`${path}.${name}`, "loss 用于记录本地训练损失，请另选指标名。")
    else if (
      ["seen_", "unseen_"].some((prefix) => name.startsWith(prefix) && Object.hasOwn(used, name.slice(prefix.length)))
    )
      problem(`${path}.${name}`, "名称与自动生成的分组指标重复。")
    else selected.push({ ...spec, name, component: spec.name })
  }
  if (Object.keys(used).length > 16) problem(path, "每份实验最多配置 16 个指标。")
  output.metrics = selected
  if (federation) {
    Object.assign(output, federation.fields)
    sourcePaths.epochs = "mate.federation.rounds"
    if (!named("others", "early_stop")) problem("others", "请保留 early_stop 组件。")
    if (!named("schedulers", "scheduler")) problem("schedulers", "请保留 scheduler 组件。")
  }
  if (!evaluating) {
    const components = output.components as TrainingComponents
    if (mate.save_stopping_checkpoint === true) components.saveStoppingCheckpoint = true
    for (const item of entries.get("others") ?? []) {
      if (!("monitor" in item.params) || !("used_metric" in (validate?.params ?? {}))) continue
      const monitor = read(item.params.monitor)
      if (!selected.some((spec) => spec.name === monitor))
        problem(`${item.path}.params.monitor`, `请选择 ${path} 中的指标名。`)
    }
  }
  return { name, output, sourcePaths }
}

export const modelFields = {
  width: "d_model",
  inner_width: "d_ff",
  cycle_layers: "e_layers",
  sequence_layers: "d_layers",
  attention_heads: "n_heads",
  dropout: "dropout",
} as const
type Component = ReturnType<ReturnType<typeof readComponents>["primary"]>
function defaultNumber(item: Component, key: string) {
  const value = item?.definition?.parameters.find((p) => p.name === key)?.default
  return value !== undefined && Number.isFinite(Number(value)) ? Number(value) : undefined
}

interface TrainingInputs {
  primary: ReturnType<typeof readComponents>["primary"]
  named: ReturnType<typeof readComponents>["named"]
  read: (value: unknown) => unknown
  problem: Warn
  output: Source
  bind: (field: string, path: string, value: unknown) => void
  modelName?: string
  defaultRate: unknown
  staged: boolean
}

function training({
  primary,
  named,
  read,
  problem,
  output,
  bind,
  modelName,
  defaultRate,
  staged,
}: TrainingInputs): TrainingComponents {
  // Only project fields used by scheduling and reporting. DeepPlatform constructs all components.
  const pick = (scope: string, name: string) =>
    staged ? named(scope, `${name}_FT`) : (named(scope, name) ?? primary(scope))
  const optimizer = pick("optimizers", "optimizer")
  const scheduler = pick("schedulers", "scheduler")
  const params = optimizer?.params ?? {}
  const path = `${optimizer?.path ?? "optimizers"}.params`
  if (params.model !== undefined && params.model !== `@${modelName}`)
    problem(`${path}.model`, `优化器应引用模型 "@${modelName}"。`)
  bind("learning_rate", `${path}.lr`, params.lr ?? defaultNumber(optimizer, "lr") ?? defaultRate)
  const settings: TrainingComponents = { loss: primary("loss")?.type }
  if (scheduler?.params.train_epochs !== undefined && read(scheduler.params.train_epochs) !== output.epochs)
    problem(`${scheduler.path}.params.train_epochs`, '调度轮数与 mate.epochs 不一致，可引用 "@epochs"。')
  if (staged) {
    const lp = named("schedulers", "scheduler_LP")
    if (lp?.params.train_epochs !== undefined && read(lp.params.train_epochs) !== output.head_epochs)
      problem(`${lp.path}.params.train_epochs`, "预测头的调度轮数应与 task.params.lp_epochs 一致。")
  }
  function monitor(item: Component): EarlyStop | undefined {
    if (!item) return
    const metric = read(item.params.monitor)
    if (typeof metric !== "string") return
    const direction = read(item.params.which_is_better)
    return {
      enabled: read(item.params.enable) !== false,
      monitor: metric,
      whichIsBetter: direction === "higher" || direction === "less" ? direction : undefined,
    }
  }
  settings.earlyStop = monitor(pick("others", "early_stop"))
  if (staged) settings.earlyStopLP = monitor(named("others", "early_stop_LP"))
  return settings
}
