import { type Extensions, type Registry, uploadScopes } from "../../http/components"
import { type MetricSpec, numberFields, type TrainingComponents } from "../../http/experiments"
import { readComponents, record, type Source, type Warn } from "./catalog"

export type ResolveSplit = (
  binding: string,
) => { id: string; versionId: string; split: number; dataset?: string } | undefined

/** 已有权重在配置中的引用：相对于持久目录的路径，摘要由服务端按记录补全。 */
export interface Reference {
  path: string
  kind: "asset" | "checkpoint"
  id: string
  file?: "best.npz" | "last.npz" | "checkpoint"
}
const id = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"
const checkpoint = new RegExp(`^(runs|weights)/(${id})/(best\\.npz|last\\.npz|checkpoint)$`)
const asset = new RegExp(`^models/(${id})$`)
export function parseReference(value: unknown): Reference | undefined {
  if (typeof value !== "string") return undefined
  const weights = checkpoint.exec(value)
  if (weights)
    return {
      path: value,
      kind: "checkpoint",
      id: weights[2] ?? "",
      file: weights[3] as Reference["file"],
    }
  const model = asset.exec(value)
  return model ? { path: value, kind: "asset", id: model[1] ?? "" } : undefined
}

export const referenceHint =
  "runs/<运行编号>/checkpoint、runs/<运行编号>/best.npz、weights/<权重编号>/last.npz 或 models/<模型编号>"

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
  const { entries, first, named, metrics } = readComponents(raw, mate, problem, registry)
  const task = first("task", true)
  const evaluating = task?.type === "BatteryLifeEvaluate"
  const staged = task?.type === "LPFT"
  const transfer = staged || task?.type === "BatteryLifeFinetune"
  const factory = first("datafactory", true)
  const model = first("model", true)
  const graph = model?.type === "ONNX"
  if (graph && !evaluating) problem("task.type", "ONNX 模型需要 BatteryLifeEvaluate 任务。")
  if (staged && graph) problem("task.type", "ONNX 模型不能微调。")

  const name = typeof mate.experiment === "string" ? mate.experiment.trim() : ""
  if (!name || name.length > 80 || /\p{Cc}/u.test(name)) problem("mate.experiment", "请填写 1 至 80 个字符的实验名称。")
  else if (name !== mate.experiment) problem("mate.experiment", "实验名称首尾不能有空白。")
  else if (/[\\/]/.test(name) || name === "." || name === "..")
    problem("mate.experiment", "实验名称是平台实验目录的一部分，不能包含路径。")
  if (!Number.isInteger(mate.seed) || typeof mate.seed !== "number" || mate.seed < 0 || mate.seed > 2147483647)
    problem("mate.seed", "随机种子应为 0 到 2147483647 的整数。")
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
  const extensions: Extensions = {}
  function resolveParam(value: unknown, path: string): unknown {
    if (Array.isArray(value)) return value.map((v, i) => resolveParam(v, `${path}.${i}`))
    if (record(value))
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveParam(v, `${path}.${k}`)]))
    if (typeof value === "string" && value.startsWith("@") && !variable(value))
      problem(path, "自定义参数只允许引用 mate 变量，优化器的 model 可引用模型。")
    return read(value)
  }
  for (const scope of uploadScopes) {
    const item = first(scope)
    if (item?.registration?.origin !== "uploaded") continue
    const params = Object.fromEntries(
      Object.entries(item.params)
        .filter(([k]) => k !== "model" || scope !== "optimizers")
        .map(([k, v]) => [k, resolveParam(v, `${item.path}.params.${k}`)]),
    )
    extensions[scope] = { type: item.type, digest: item.registration.digest, params }
  }
  if (Object.keys(extensions).length) output.extensions = extensions
  function bind(field: string, path: string, value: unknown) {
    const key = variable(value)
    sourcePaths[field] = key ? `mate.${key}` : path
    output[field] = read(value)
  }
  bind("device", "mate.device", mate.device)
  // 工作台为每次运行分配一张显卡，进程内固定是 cuda:0；其他编号表示指定显卡。
  if (output.device === "cuda:0") output.device = "auto"
  bind("target_task_type", "mate.target_task_type", mate.target_task_type ?? "eol")
  bind("model", "model.type", model?.type)

  const dataset = factory?.params.dataset
  const part = typeof dataset === "string" && dataset.trim() ? resolve?.(dataset.trim()) : undefined
  if (typeof dataset !== "string" || !dataset.trim())
    problem("datafactory.params.dataset", "请填写已保存划分的名称，可在上方选择划分。")
  else if (resolve && !part)
    problem("datafactory.params.dataset", `划分 ${dataset} 不存在或已删除，请重新选择本机划分。`)
  bind("split_id", "datafactory.params.dataset", part?.id)
  bind("dataset_version_id", "datafactory.params.dataset", part?.versionId)

  const runtime = first("runtime")
  if (runtime?.params.device !== undefined && read(runtime.params.device) !== mate.device)
    problem(`${runtime.path}.params.device`, '运行设备与 mate.device 不一致，可使用 "@device"。')
  const reference = parseReference(mate.pretrain_path)
  if (mate.pretrain_path !== undefined && !reference) problem("mate.pretrain_path", `请使用 ${referenceHint}。`)
  if (evaluating || transfer) {
    if (!reference) problem("mate.pretrain_path", `请填写已有权重的路径，例如 ${referenceHint}。`)
    else if (graph !== (reference.kind === "asset"))
      problem(
        "mate.pretrain_path",
        graph ? `ONNX 模型使用 models/<模型编号>。` : `原生权重使用 runs/<运行编号>/<权重文件>。`,
      )
  } else if (reference) problem("mate.pretrain_path", "只有评估和微调任务读取已有权重。")
  if (reference) {
    // 摘要不在配置里：服务端按这里的编号从持久目录的记录补全。
    output.pretrain_path = reference.path
    if (reference.kind === "asset") output.model_asset_id = reference.id
    else if (transfer) {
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
  const threshold = data.early_cycle_threshold ?? network.early_cycle_threshold
  const points = data.charge_discharge_len ?? network.charge_discharge_length
  bind("early_cycles", "datafactory.params.early_cycle_threshold", threshold)
  bind("points_per_cycle", "datafactory.params.charge_discharge_len", points)
  if (
    network.charge_discharge_length !== undefined &&
    read(network.charge_discharge_length) !== output.points_per_cycle
  )
    problem("model.params.charge_discharge_length", "模型和数据工厂的每圈采样点数不一致。")
  if (
    !transfer &&
    network.early_cycle_threshold !== undefined &&
    read(network.early_cycle_threshold) !== output.early_cycles
  )
    problem("model.params.early_cycle_threshold", "模型和数据工厂的观察窗口不一致。")
  if (data.weighted_loss !== undefined && value("weighted_loss") !== false)
    problem("datafactory.params.weighted_loss", "当前计算组件只支持未加权的损失。")
  if (data.seq_len !== undefined && value("seq_len") !== 1)
    problem("datafactory.params.seq_len", "当前只支持 seq_len 为 1。")
  if (data.root_path !== undefined || data.num_workers !== undefined)
    note("datafactory.params", "数据目录由划分绑定，并发由调度器分配。root_path 与 num_workers 仅保留原文。")
  if (data.eval_cycle_min !== undefined || data.eval_cycle_max !== undefined)
    note("datafactory.params", "当前计算使用 early_cycle_threshold 指定的固定窗口，不执行逐圈滑动评估。")
  if (!evaluating) bind("epochs", "mate.epochs", mate.epochs)

  if (evaluating) {
    bind("evaluation_role", "mate.evaluation_role", mate.evaluation_role ?? "test")
    if (!graph && Object.keys(network).length)
      note("model.params", "评估按训练快照恢复原模型，模型参数必须与原网络一致。")
    for (const scope of ["optimizers", "schedulers", "loss", "others", "hook"] as const)
      if (entries.get(scope)?.length) note(scope, "评估不执行训练，此组件在评估中不使用。")
  }
  if (transfer) {
    const options = mapping(mate.transfer, "mate.transfer", ["target_train_sizes", "seed_repeats"])
    bind("source_cycles", "model.params.early_cycle_threshold", network.early_cycle_threshold ?? threshold)
    bind("target_train_sizes", "mate.transfer.target_train_sizes", options.target_train_sizes)
    bind("seed_repeats", "mate.transfer.seed_repeats", options.seed_repeats ?? 1)
    // 微调方式由平台任务表达：LPFT 先训练预测头再全量微调，BatteryLifeFinetune 由优化器训练的参数决定。
    const optimizer = staged ? named("optimizers", "optimizer_FT") : first("optimizers")
    const used = read(optimizer?.params.used_parameters)
    const headOnly = Array.isArray(used) && used.length === 1 && used[0] === "head_output"
    const strategy = staged ? "staged" : used === "ALL" ? "full" : headOnly ? "head" : undefined
    if (!staged && !strategy)
      problem(
        `${optimizer?.path ?? "optimizers"}.params.used_parameters`,
        "BatteryLifeFinetune 用优化器的 used_parameters 选择方式：ALL 为全量微调，[head_output] 为只训练预测头。",
      )
    bind(
      "transfer_strategies",
      staged ? "task.type" : `${optimizer?.path ?? "optimizers"}.params.used_parameters`,
      strategy ? [strategy] : [],
    )
    bind(
      "head_epochs",
      staged ? "task.params.lp_epochs" : "task.type",
      staged ? (read(task?.params.lp_epochs) ?? 10) : 0,
    )
  }
  if (!evaluating) {
    bind("seed", "mate.seed", mate.seed)
    bind("batch_size", "datafactory.params.batch_size", data.batch_size)
    for (const [field, param] of Object.entries(modelFields)) {
      const fallback = extensions.model
        ? numberFields[field as keyof typeof modelFields].initial
        : field === "attention_heads"
          ? numberFields.attention_heads.initial
          : model?.type === "CPTransformer"
            ? transformerDefaults[field]
            : undefined
      bind(field, `model.params.${param}`, network[param] ?? fallback)
    }
    if (extensions.model && transfer) {
      if (output.source_cycles !== output.early_cycles)
        problem("model.params.early_cycle_threshold", "自定义模型需保留源网络的完整输入窗口。")
      if (String(output.transfer_strategies) !== "full") problem("task.type", "自定义模型只支持全量微调。")
    }
    if (model?.type === "CPTransformer") {
      if (network.activation !== undefined && read(network.activation) !== "relu")
        problem("model.params.activation", "只支持 relu 激活。")
      if (network.output_num !== undefined && read(network.output_num) !== 1)
        problem("model.params.output_num", "EOL 任务只输出一个数值。")
      if (network.factor !== undefined) note("model.params.factor", "当前采用全注意力，不使用稀疏注意力系数。")
    }
    output.components = training({
      first,
      named,
      read,
      problem,
      note,
      output,
      bind,
      modelName: model?.name,
      transfer,
      staged,
    })
  }

  const names = new Set(metrics.map((m) => m.name))
  if (metrics.length > 16) problem("metric", "每份实验最多配置 16 个指标。")
  // 结果页、迁移对照和模型库按这三个指标比较运行，它们取自平台的输出
  for (const name of ["mae", "rmse", "mape"])
    if (!names.has(name)) problem("metric", `实验需要声明 ${name} 指标，工作台用它比较运行结果。`)
  if (metrics.length)
    output.metrics = metrics.map((m) => {
      const k = read(m.params.k)
      if (m.type === "accuracy" && (typeof k !== "number" || !Number.isFinite(k) || k <= 0 || k > 1))
        problem(`${m.path}.params.k`, "准确率阈值应大于 0 且不超过 1。")
      // 指标按小写名称计算；目录里的写法只用于展示
      return { name: m.name, type: m.type.toLowerCase(), k } as MetricSpec
    })
  const validate = first("validate")
  const used = validate?.params.used_metric
  if (used !== undefined) {
    for (const [name, ref] of Object.entries(mapping(used, "validate.params.used_metric"))) {
      if (typeof ref !== "string" || !ref.startsWith("@") || !names.has(ref.slice(1)))
        problem(`validate.params.used_metric.${name}`, '请引用已声明的指标，例如 "@mae"。')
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
}
const transformerDefaults: Record<string, number> = {
  width: 128,
  inner_width: 256,
  cycle_layers: 6,
  sequence_layers: 4,
  dropout: 0,
}

interface TrainingInputs {
  first: ReturnType<typeof readComponents>["first"]
  named: ReturnType<typeof readComponents>["named"]
  read: (value: unknown) => unknown
  problem: Warn
  note: Warn
  output: Source
  bind: (field: string, path: string, value: unknown) => void
  modelName?: string
  transfer: boolean
  staged: boolean
}

function training({
  first,
  named,
  read,
  problem,
  note,
  output,
  bind,
  modelName,
  transfer,
  staged,
}: TrainingInputs): TrainingComponents {
  // LPFT 为两个阶段各配一组组件。现有计算进程两阶段共用一组设置，取 FT 阶段的那组。
  const pick = (scope: "optimizers" | "schedulers" | "others", prefix: string, required: boolean) => {
    if (!staged) return first(scope, required)
    const item = named(scope, `${prefix}_FT`)
    if (!item && required) problem(scope, `LPFT 需要名为 ${prefix}_FT 的组件。`)
    return item
  }
  const optimizer = pick("optimizers", "optimizer", true)
  const scheduler = pick("schedulers", "scheduler", false)
  const hook = first("hook")
  const early = pick("others", "early_stop", false)
  const loss = first("loss", true)
  const params = optimizer?.params ?? {}
  const path = `${optimizer?.path ?? "optimizers"}.params`
  if (optimizer && params.model !== `@${modelName}`) problem(`${path}.model`, `优化器应引用模型 "@${modelName}"。`)
  const used = params.used_parameters
  const headOnly = Array.isArray(used) && used.length === 1 && used[0] === "head_output"
  if (used !== undefined && used !== "ALL" && !(headOnly && transfer && !staged))
    problem(`${path}.used_parameters`, "当前仅支持 ALL，或在 BatteryLifeFinetune 任务中用 [head_output] 只训练预测头。")
  if (staged && used !== "ALL") problem(`${path}.used_parameters`, "LPFT 的 FT 阶段应使用 ALL。")
  if (staged && (first("optimizers") || first("schedulers") || first("others")))
    note("task.type", "当前运行时两个微调阶段共用 FT 阶段的优化器、调度和早停设置。")
  bind("learning_rate", `${path}.lr`, params.lr)
  const number = (value: unknown, at: string, min: number, max: number, whole = false) => {
    const result = read(value)
    if (
      typeof result !== "number" ||
      !Number.isFinite(result) ||
      result < min ||
      result > max ||
      (whole && !Number.isInteger(result))
    ) {
      problem(at, `${at} 应为 ${min} 到 ${max} 的${whole ? "整数" : "数值"}。`)
      return min
    }
    return result
  }
  const settings: TrainingComponents = {
    optimizer: "adamBuilder",
    weightDecay: number(params.weight_decay ?? 0, `${path}.weight_decay`, 0, 1),
    loss: loss?.type === "l1" ? "mae" : "mse",
  }
  if (scheduler && scheduler.registration?.origin !== "uploaded") {
    const { train_epochs, max_lr, pct_start } = scheduler.params
    if (read(train_epochs) !== output.epochs)
      problem(`${scheduler.path}.params.train_epochs`, '调度轮数与 mate.epochs 不一致，可引用 "@epochs"。')
    settings.scheduler = {
      maxLr: number(max_lr, `${scheduler.path}.params.max_lr`, 0.000001, 0.1),
      pctStart: number(pct_start ?? 0.2, `${scheduler.path}.params.pct_start`, 0.001, 0.999),
    }
  }
  if (hook && hook.registration?.origin !== "uploaded")
    settings.batchLogInterval = number(hook.params.interval, `${hook.path}.params.interval`, 1, 1000000, true)
  if (early) {
    const { enable, monitor, which_is_better, patience, least_epoch, delta } = early.params
    if (typeof enable !== "boolean") problem(`${early.path}.params.enable`, "请使用 true 或 false。")
    if (enable) {
      if (which_is_better !== "less" || !["mae", "mape", "rmse"].includes(String(monitor)))
        problem(`${early.path}.params.monitor`, "早停支持 mae、mape 或 rmse，方向为 less。")
      settings.earlyStop = {
        monitor: monitor as "mae" | "mape" | "rmse",
        patience: number(patience, `${early.path}.params.patience`, 1, 500, true),
        leastEpoch: number(least_epoch, `${early.path}.params.least_epoch`, 0, 500, true),
        delta: number(delta ?? 0, `${early.path}.params.delta`, 0, 1e6),
      }
    }
  }
  return settings
}
