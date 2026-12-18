import { type Extensions, type Registry, uploadScopes } from "../../http/components"
import { type MetricSpec, numberFields, type TrainingComponents } from "../../http/experiments"
import { readComponents, record, type Source, type Warn } from "./catalog"

export type ResolveSplit = (id: string) => { versionId: string; split: number; dataset?: string } | undefined

/** Convert only explicitly supported components into a worker request. Keep the source paths for diagnostics. */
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
  const { first, metrics } = readComponents(raw, mate, problem, registry)
  const task = first("task", true)
  const evaluating = task?.type === "BatteryLifeEvaluate"
  const federated = task?.type === "BatteryLifeFederated"
  const transfer = task?.type === "BatteryLifeFinetune"
  const factory = first("datafactory", true)
  const model = first("model", true)
  const graph = model?.type === "ONNX"
  if (graph && !evaluating) problem("task.type", "ONNX 模型需要 BatteryLifeEvaluate 任务。")
  const keys = ["name", "target_task_type", ...(federated ? ["federated", "clients"] : ["split"])]
  if (evaluating) keys.push("evaluation_role")
  else keys.push("mc_samples")
  if (graph) keys.push("onnx")
  else if (evaluating || transfer) keys.push("checkpoint", "weights")
  if (transfer) keys.push("transfer")
  const bl = mapping(raw.batteryland, "batteryland", keys)
  const name = typeof bl.name === "string" ? bl.name.trim() : ""
  if (!name || name.length > 80 || /\p{Cc}/u.test(name))
    problem("batteryland.name", "请填写 1 至 80 个字符的实验名称。")
  if (typeof mate.experiment !== "string" || !mate.experiment.trim())
    problem("mate.experiment", "请填写 DeepPlatform 实验标识。")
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
  bind("target_task_type", "batteryland.target_task_type", bl.target_task_type ?? "eol")
  bind("model", "model.type", model?.type)
  function split(value: unknown, path: string) {
    const entry = mapping(value, path, federated ? ["id", "version", "name"] : ["id", "version"])
    if (typeof entry.id !== "string" || !entry.id.trim()) {
      problem(`${path}.id`, "请在工作台选择划分或补全划分编号。")
      return
    }
    const result = resolve?.(entry.id)
    if (resolve && !result) problem(`${path}.id`, "划分不存在或已删除，请重新选择本机划分。")
    if (entry.version !== undefined && (!Number.isInteger(entry.version) || Number(entry.version) < 1))
      problem(`${path}.version`, "划分版本应为正整数。")
    else if (result && entry.version !== undefined && entry.version !== result.split)
      problem(`${path}.version`, `该划分对应 S${result.split}，请重新选择或修正版本。`)
    return { id: entry.id, name: entry.name, ...result }
  }
  if (federated) {
    const fed = mapping(bl.federated, "batteryland.federated", [
      "strategy",
      "rounds",
      "local_epochs",
      "expected_clients",
    ])
    const strategy = mapping(fed.strategy, "batteryland.federated.strategy", ["name", "parameters"])
    const parameterPath = "batteryland.federated.strategy.parameters"
    sourcePaths.strategy_parameters = parameterPath
    if (strategy.parameters !== undefined) {
      const parameters = mapping(strategy.parameters, parameterPath)
      if (Object.keys(parameters).length)
        output.strategy_parameters = Object.fromEntries(
          Object.entries(parameters).map(([key, value]) => [key, read(value)]),
        )
    }
    const clients = Array.isArray(bl.clients) ? bl.clients.map((c, i) => split(c, `batteryland.clients.${i}`)) : []
    if (clients.length < 2 || clients.length > 8 || clients.length !== fed.expected_clients)
      problem("batteryland.clients", "本机模拟需要 2 至 8 个客户端划分，且数量应与 expected_clients 一致。")
    bind("split_id", "batteryland.clients.0.id", clients[0]?.id)
    bind("dataset_version_id", "batteryland.clients.0.id", clients[0]?.versionId)
    bind(
      "additional_splits",
      "batteryland.clients",
      clients.slice(1).map((c) => c?.id),
    )
    if (clients.some((c) => c?.name !== undefined)) {
      sourcePaths.client_names = "batteryland.clients"
      output.client_names = clients.map((c, i) => (c?.name === undefined ? `C${i + 1}` : c.name))
    }
    bind("epochs", "batteryland.federated.rounds", fed.rounds)
    bind("local_epochs", "batteryland.federated.local_epochs", fed.local_epochs)
    bind("federated_strategy", "batteryland.federated.strategy.name", strategy.name)
  } else {
    const part = split(bl.split, "batteryland.split")
    bind("split_id", "batteryland.split.id", part?.id)
    bind("dataset_version_id", "batteryland.split.id", part?.versionId)
    if (part?.dataset && factory?.params.dataset && read(factory.params.dataset) !== part.dataset)
      note("datafactory.params.dataset", `当前绑定数据集为「${part.dataset}」。计算以选定划分的已保存成员为准。`)
    if (!evaluating) bind("epochs", "mate.epochs", mate.epochs)
  }
  if (!resolve && output.split_id && sourcePaths.split_id) sourcePaths.dataset_version_id = sourcePaths.split_id
  const runtime = first("runtime")
  if (runtime?.params.device !== undefined && read(runtime.params.device) !== mate.device)
    problem(`${runtime.path}.params.device`, '运行设备与 mate.device 不一致，可使用 "@device"。')
  if (mate.pretrain_path !== undefined)
    note("mate.pretrain_path", "工作台不会读取配置中的磁盘路径。预训练模型仅使用已绑定的权重。")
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

  if (evaluating) {
    bind("evaluation_role", "batteryland.evaluation_role", bl.evaluation_role ?? "test")
    if (graph) {
      const asset = mapping(bl.onnx, "batteryland.onnx", ["id", "sha256"])
      bind("model_asset_id", "batteryland.onnx.id", asset.id)
      bind("model_sha256", "batteryland.onnx.sha256", asset.sha256)
    } else if (Object.keys(network).length) note("model.params", "评估按训练快照恢复原模型，模型参数必须与原网络一致。")
    for (const scope of ["optimizers", "schedulers", "loss", "others", "hook"] as const) {
      if (first(scope)) problem(scope, "评估不执行训练，请移除此组件。")
    }
  }
  if (transfer || (evaluating && !graph)) {
    const weight = mapping(bl.weights, "batteryland.weights", ["file", "sha256"])
    bind(transfer ? "source_run_id" : "weight_run_id", "batteryland.checkpoint", bl.checkpoint)
    bind(transfer ? "source_sha256" : "model_sha256", "batteryland.weights.sha256", weight.sha256)
    bind(transfer ? "source_checkpoint" : "checkpoint", "batteryland.weights.file", weight.file)
  }
  if (transfer) {
    const options = mapping(bl.transfer, "batteryland.transfer", [
      "strategies",
      "target_train_sizes",
      "head_epochs",
      "seed_repeats",
    ])
    bind("transfer_strategies", "batteryland.transfer.strategies", options.strategies)
    bind("target_train_sizes", "batteryland.transfer.target_train_sizes", options.target_train_sizes)
    bind("head_epochs", "batteryland.transfer.head_epochs", options.head_epochs ?? 0)
    bind("seed_repeats", "batteryland.transfer.seed_repeats", options.seed_repeats ?? 1)
    bind("source_cycles", "model.params.early_cycle_threshold", network.early_cycle_threshold ?? threshold)
  }
  if (!evaluating) {
    bind("seed", "mate.seed", mate.seed)
    bind("mc_samples", "batteryland.mc_samples", bl.mc_samples ?? 0)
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
      if (String(output.transfer_strategies) !== "full")
        problem("batteryland.transfer.strategies", "自定义模型只支持全量微调 [full]。")
    }
    if (model?.type === "CPTransformer") {
      if (network.activation !== undefined && read(network.activation) !== "relu")
        problem("model.params.activation", "只支持 relu 激活。")
      if (network.output_num !== undefined && read(network.output_num) !== 1)
        problem("model.params.output_num", "EOL 任务只输出一个数值。")
      if (network.factor !== undefined) note("model.params.factor", "当前采用全注意力，不使用稀疏注意力系数。")
    }
    const settings = training({ first, read, problem, output, bind, modelName: model?.name, transfer, federated })
    output.components = settings
  }

  const names = new Set(metrics.map((m) => m.name))
  if (metrics.length > 16) problem("metric", "每份实验最多配置 16 个指标。")
  if (metrics.length)
    output.metrics = metrics.map((m) => {
      const k = read(m.params.k)
      if (m.type === "accuracy" && (typeof k !== "number" || !Number.isFinite(k) || k <= 0 || k > 1))
        problem(`${m.path}.params.k`, "准确率阈值应大于 0 且不超过 1。")
      return { name: m.name, type: m.type, k } as MetricSpec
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
  read: (value: unknown) => unknown
  problem: Warn
  output: Source
  bind: (field: string, path: string, value: unknown) => void
  modelName?: string
  transfer: boolean
  federated: boolean
}

function training({
  first,
  read,
  problem,
  output,
  bind,
  modelName,
  transfer,
  federated,
}: TrainingInputs): TrainingComponents {
  const optimizer = first("optimizers", true)
  const scheduler = first("schedulers")
  const hook = first("hook")
  const early = first("others")
  const loss = first("loss", true)
  const params = optimizer?.params ?? {}
  if (optimizer && params.model !== `@${modelName}`)
    problem(`${optimizer.path}.params.model`, `优化器应引用模型 "@${modelName}"。`)
  if (params.used_parameters !== undefined && params.used_parameters !== "ALL") {
    const head =
      Array.isArray(params.used_parameters) &&
      params.used_parameters.length === 1 &&
      params.used_parameters[0] === "head_output"
    if (!head || !transfer || String(output.transfer_strategies) !== "head")
      problem("optimizers.params.used_parameters", "当前仅支持 ALL，或在 head 微调中使用 [head_output]。")
  }
  bind("learning_rate", `${optimizer?.path ?? "optimizers"}.params.lr`, params.lr)
  const number = (value: unknown, path: string, min: number, max: number, whole = false) => {
    const result = read(value)
    if (
      typeof result !== "number" ||
      !Number.isFinite(result) ||
      result < min ||
      result > max ||
      (whole && !Number.isInteger(result))
    ) {
      problem(path, `${path} 应为 ${min} 到 ${max} 的${whole ? "整数" : "数值"}。`)
      return min
    }
    return result
  }
  const settings: TrainingComponents = {
    optimizer: optimizer?.type === "adamBuilder" ? "adamBuilder" : "adamWBuilder",
    weightDecay: number(
      params.weight_decay ?? (optimizer?.type === "adamBuilder" ? 0 : 0.01),
      "optimizers.params.weight_decay",
      0,
      1,
    ),
    loss: loss?.type === "mae" ? "mae" : "mse",
  }
  if (scheduler && scheduler.registration?.origin !== "uploaded") {
    const { train_epochs, max_lr, pct_start } = scheduler.params
    if (read(train_epochs) !== (federated ? output.local_epochs : output.epochs))
      problem(
        `${scheduler.path}.params.train_epochs`,
        federated ? "请使用客户端本地轮数。" : '调度轮数与 mate.epochs 不一致，可引用 "@epochs"。',
      )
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
      if (federated) problem(early.path, "联邦模拟按固定轮数聚合，暂不支持提前停止。")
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
