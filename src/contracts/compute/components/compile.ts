import { type Extensions, type Registry, uploadScopes } from "../../http/components"
import { type EarlyStop, type MetricSpec, numberFields, type TrainingComponents } from "../../http/experiments"
import { readComponents, record, type Source, type Warn } from "./catalog"
import { compileFederation } from "./federation"

export type ResolveSplit = (
  binding: string,
) => { id: string; versionId: string; split: number; dataset?: string } | undefined

/** 已有权重在配置中的引用：相对于持久目录的路径，摘要由服务端按记录补全。 */
export interface Reference {
  path: string
  kind: "asset" | "checkpoint"
  id: string
  file?: "checkpoint"
}
const id = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"
const checkpoint = new RegExp(`^runs/(${id})/checkpoint$`)
const asset = new RegExp(`^models/(${id})$`)
export function parseReference(value: unknown): Reference | undefined {
  if (typeof value !== "string") return undefined
  const weights = checkpoint.exec(value)
  if (weights)
    return {
      path: value,
      kind: "checkpoint",
      id: weights[1] ?? "",
      file: "checkpoint",
    }
  const model = asset.exec(value)
  return model ? { path: value, kind: "asset", id: model[1] ?? "" } : undefined
}

export const referenceHint = "runs/<运行编号>/checkpoint 或 models/<模型编号>"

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
  // auto 由调度器选择一张空闲显卡，cuda:N 指定工作台可见编号为 N 的显卡，cpu 不占用显卡
  bind("device", "mate.device", mate.device)
  bind("target_task_type", "mate.target_task_type", mate.target_task_type ?? "eol")
  bind("model", "model.type", model?.type)

  const federation = compileFederation(mate, resolve, problem)
  if (federation) {
    if (mate.device === "cpu") problem("mate.device", "联邦模拟需要 NVIDIA 显卡，请选择 auto 或 cuda:N。")
    if (task?.type !== "BatteryLifeRun") problem("task.type", "联邦模拟的本地任务应使用 BatteryLifeRun。")
    if (factory?.type !== "BatteryLifeDatasetFactory")
      problem("datafactory.type", "联邦模拟需要 BatteryLifeDatasetFactory。")
    if (factory?.params.dataset !== undefined)
      problem("datafactory.params.dataset", "请在联邦客户端中选择划分，移除此处的 dataset。")
  }
  const dataset = factory?.params.dataset
  const part = federation
    ? federation.primary
    : typeof dataset === "string" && dataset.trim()
      ? resolve?.(dataset.trim())
      : undefined
  if (!federation && (typeof dataset !== "string" || !dataset.trim()))
    problem("datafactory.params.dataset", "请填写已保存划分的名称，可在上方选择划分。")
  else if (!federation && resolve && !part)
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
        graph ? `ONNX 模型使用 models/<模型编号>。` : `原生权重使用 runs/<运行编号>/checkpoint。`,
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
    problem("model.params.charge_discharge_length", "model 与 datafactory 的每圈采样点数不一致。")
  if (
    !transfer &&
    network.early_cycle_threshold !== undefined &&
    read(network.early_cycle_threshold) !== output.early_cycles
  )
    problem("model.params.early_cycle_threshold", "model 与 datafactory 的观察窗口不一致。")
  if (data.weighted_loss !== undefined && value("weighted_loss") !== false)
    problem("datafactory.params.weighted_loss", "当前计算组件只支持未加权的损失。")
  if (data.seq_len !== undefined && value("seq_len") !== 1)
    problem("datafactory.params.seq_len", "当前只支持 seq_len 为 1。")
  if (data.root_path !== undefined || data.num_workers !== undefined)
    note("datafactory.params", "运行时由划分指定 root_path，由调度器分配 num_workers。")
  if (data.eval_cycle_min !== undefined || data.eval_cycle_max !== undefined)
    note("datafactory.params", "固定窗口由 early_cycle_threshold 指定，忽略 eval_cycle_min 和 eval_cycle_max。")
  if (!evaluating) bind("epochs", "mate.epochs", mate.epochs)

  if (evaluating) {
    bind("evaluation_role", "mate.evaluation_role", mate.evaluation_role ?? "test")
    if (!graph && Object.keys(network).length)
      note("model.params", "评估按训练快照恢复原模型，模型参数必须与原网络一致。")
    for (const scope of ["optimizers", "schedulers", "loss", "others", "hook"] as const)
      if (entries.get(scope)?.length) note(scope, "评估不执行训练，此组件在评估中不使用。")
  }
  if (transfer) {
    const options =
      mate.transfer === undefined ? {} : mapping(mate.transfer, "mate.transfer", ["target_train_sizes", "seed_repeats"])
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
      output,
      bind,
      modelName: model?.name,
      transfer,
      staged,
    })
  }

  const declared = new Map<string, MetricSpec>()
  for (const item of metrics) {
    const type = item.type.toLowerCase() as MetricSpec["type"]
    const spec: MetricSpec = { name: item.name, type }
    if (type === "accuracy") {
      const k = read(item.params.k)
      if (typeof k !== "number" || !Number.isFinite(k) || k <= 0 || k > 1)
        problem(`${item.path}.params.k`, "准确率阈值应大于 0 且不超过 1。")
      else spec.k = k
    }
    declared.set(item.name, spec)
  }
  const validate = first("validate", true)
  const path = `${validate?.path ?? "validate"}.params.used_metric`
  const used = mapping(validate?.params.used_metric, path)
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
    if (validate?.type.toLowerCase() !== "batterylifevalidate")
      problem("validate.type", "联邦模拟需要 batteryLifeValidate。")
  }
  if (!evaluating) {
    const components = output.components as TrainingComponents
    if (mate.save_stopping_checkpoint === true) components.saveStoppingCheckpoint = true
    for (const item of entries.get("others") ?? []) {
      if (item.type.toLowerCase() !== "earlystop") continue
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
  output,
  bind,
  modelName,
  transfer,
  staged,
}: TrainingInputs): TrainingComponents {
  // 分阶段实验的从头训练对照使用 FT 组件。
  const pick = (scope: "optimizers" | "schedulers" | "others", prefix: string, required: boolean) => {
    if (!staged) return first(scope, required)
    const item = named(scope, `${prefix}_FT`)
    if (!item && required) problem(scope, `LPFT 需要名为 ${prefix}_FT 的组件。`)
    return item
  }
  const optimizer = pick("optimizers", "optimizer", true)
  const scheduler = pick("schedulers", "scheduler", false)
  const hook = first("hook")
  const early = staged ? named("others", "early_stop_FT") : (named("others", "early_stop") ?? first("others"))
  const loss = first("loss", true)
  const params = optimizer?.params ?? {}
  const path = `${optimizer?.path ?? "optimizers"}.params`
  if (optimizer && params.model !== `@${modelName}`) problem(`${path}.model`, `优化器应引用模型 "@${modelName}"。`)
  const used = params.used_parameters
  const headOnly = Array.isArray(used) && used.length === 1 && used[0] === "head_output"
  if (used !== undefined && used !== "ALL" && !(headOnly && transfer && !staged))
    problem(`${path}.used_parameters`, "当前仅支持 ALL，或在 BatteryLifeFinetune 任务中用 [head_output] 只训练预测头。")
  if (staged && used !== "ALL") problem(`${path}.used_parameters`, "LPFT 的 FT 阶段应使用 ALL。")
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
  function earlyStop(item: NonNullable<typeof early>): EarlyStop {
    const path = `${item.path}.params`
    const { enable, monitor, which_is_better, patience, least_epoch, delta } = item.params
    const direction = read(which_is_better)
    if (typeof read(enable) !== "boolean") problem(`${path}.enable`, "请使用 true 或 false。")
    if (direction !== "less" && direction !== "higher") problem(`${path}.which_is_better`, "请选择 less 或 higher。")
    return {
      enabled: read(enable) === true,
      monitor: String(read(monitor)),
      whichIsBetter: direction === "higher" ? "higher" : "less",
      patience: number(patience, `${path}.patience`, 1, 500, true),
      leastEpoch: number(least_epoch, `${path}.least_epoch`, 0, 500, true),
      delta: number(delta ?? 0, `${path}.delta`, 0, 1e6),
    }
  }
  if (early) settings.earlyStop = earlyStop(early)
  const lp = staged && named("others", "early_stop_LP")
  if (lp) settings.earlyStopLP = earlyStop(lp)
  return settings
}
