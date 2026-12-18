import { components, definitions, type Scope, scopeLabels } from "../../contracts/compute/components/catalog"
import type { Field } from "../../contracts/compute/config"
import { parameterHints } from "../../contracts/compute/strategies"
import { maxSeedRepeats } from "../../contracts/compute/transfer"
import type { Registry } from "../../contracts/http/components"
import { type NumericKey, numberFields } from "../../contracts/http/experiments"

const help: Record<NumericKey, string> = {
  early_cycles: "按采集顺序取前 N 条循环记录，原始循环号可能与序号不同。窗口需早于每块电芯的 EOL。",
  points_per_cycle: "两段各取一半，按采集顺序线性插值。使用电压、倍率和相对容量三个通道。",
  width: "每圈嵌入的特征维度。Transformer 要求可被注意力头数整除。",
  inner_width: "残差块与 Transformer 前馈层的中间维度。",
  cycle_layers: "每圈的残差 MLP 层数。",
  sequence_layers: "跨圈的残差 MLP 或 Transformer 编码层数。",
  attention_heads: "每层自注意力并行使用的头数，隐藏维度需能被它整除。",
  dropout: "训练时随机丢弃的神经元比例。随机前向也使用此设置。",
  epochs: "训练轮数，联邦模拟时为聚合轮数。有验证组时默认按 MAE 选优，否则保留末轮。",
  batch_size: "每次梯度更新使用的最大电芯数量。",
  learning_rate: "优化器的学习率。使用 OneCycleLR 时还需核对 max_lr。",
  seed: "控制权重初始化、样本顺序与随机前向。数据划分种子单独保存。",
  mc_samples: "设为 0 关闭。设为 10 至 200 时，使用 MC Dropout 报告 5% 和 95% 分位数，区间未经校准。",
}

const descriptions: Record<Exclude<Field, NumericKey>, string> = {
  schema_version: "配置结构版本，当前为 1。与应用版本分开记录。",
  dataset_version_id: "数据集版本标识。选择 split_id 的补全项可同时填入两个标识。",
  split_id: "划分标识。按 Ctrl+Space 从已保存的划分中选择，自动同步所属数据集版本。",
  target_task_type: "预测目标。eol 表示寿命终点，单位为圈。",
  model: "基线可选择 CPMLP 或 CPTransformer。评估和迁移需要与原网络一致。",
  device: "auto 分配可用 NVIDIA 显卡，cuda:0 指定第一张可见显卡。仅 ONNX 推理使用 cpu。",
  model_asset_id: "已检查通过的 ONNX 标识。从模型库创建评估实验可带入摘要和输入形状。",
  model_sha256: "模型或权重文件的 SHA-256。服务端在执行前重新核验。",
  evaluation_role: "仅使用所选分组评估，validation 对应验证组，test 对应测试组。没有 EOL 的电芯只保留预测。",
  weight_run_id: "包含原生网络配置和训练权重的已完成运行标识。",
  checkpoint: "归档的训练权重。best.npz 对应验证最佳，last.npz 对应末轮，缺少验证集时只有末轮。",
  source_run_id: "迁移学习的源运行标识，从已归档的基线选择。",
  source_cycles: "源网络允许的最大观察窗口。目标窗口可缩短，不能超过此值。",
  source_checkpoint: "源模型的 best.npz 或 last.npz。切换权重时同时核对摘要。",
  source_sha256: "所选源权重文件的 SHA-256 摘要。",
  transfer_strategies: "微调策略列表。head 只训练预测头，full 全量微调，staged 先预测头后全量。",
  target_train_sizes: "目标域训练电芯数量列表，如 [2, 5, 10]。每档都包含从头训练的对照。",
  head_epochs: "staged 中只训练预测头的轮数，应小于总轮数。未启用 staged 时填 0。",
  seed_repeats: `连续使用 1 到 ${maxSeedRepeats} 个种子，每档样本量均重复。`,
  federated_strategy: "Flower 单机联邦模拟，支持 FedAvg、FedProx、FedOpt、SCAFFOLD。",
  strategy_parameters: "根据聚合策略选择参数。FedProx 必须填写 mu。",
  client_names: "客户端名称可省略，默认按 C1、C2 编号。在同一房间内请使用不同的名称。",
  additional_splits: "其他 1 至 7 个客户端的划分标识列表。每个客户端都需要训练电芯，各客户端不能重叠。",
  local_epochs: "每个客户端每轮聚合前的本地训练轮数，1 至 20。",
}

const descriptionsByPath: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(parameterHints).map(([key, help]) => [`batteryland.federated.strategy.parameters.${key}`, help]),
  ),
  batteryland: "名称、划分和已有权重的引用。这里只保存本机资源标识，不能填写磁盘路径。",
  "batteryland.name": "实验列表显示的名称。保存时直接读取此值，最长 80 个字符。",
  "batteryland.split": "一份已保存的数据划分。选择上方的划分，或在 id 处按 Ctrl+Space。",
  "batteryland.split.version": "划分编号 S 后的数字。与 id 同步选择。",
  "batteryland.checkpoint": "提供原始网络与归一化参数的训练运行标识。",
  "batteryland.clients": "按顺序为本机 Flower 客户端绑定不同划分。仅训练组必需。",
  "batteryland.federated": "Flower 单机模拟。expected_clients 需要与 clients 的个数相同。",
  mate: "DeepPlatform 运行参数。组件 params 中可用带引号的 @名称 引用这里的值。",
  "mate.experiment": "DeepPlatform 的实验标识。列表名称使用 batteryland.name。",
  task: "用 type 决定本次实验任务。任务只接受 type 和 params。",
  "task.type":
    "BatteryLifeRun 训练，BatteryLifeEvaluate 评估，BatteryLifeFinetune 迁移，BatteryLifeFederated 联邦模拟。",
  "datafactory.params.dataset": "显示数据集名称。实际成员由 batteryland 的本机划分决定。",
  "optimizers.params.model": '用带引号的 @名称 引用模型组件，通常为 "@model"。',
  "optimizers.params.weight_decay": "权重衰减系数，范围 0 至 1。Adam 默认 0，AdamW 默认 0.01。",
  "schedulers.params.train_epochs": '学习率调度的总轮数。训练可引用 "@epochs"，联邦模拟使用每轮本地训练轮数。',
  "schedulers.params.pct_start": "学习率上升阶段所占的比例。默认 0.2。",
  "metric.params.k": "预测相对误差低于或等于 k 的样本计为准确。0.1 表示 10%。",
  "validate.params.used_metric": '引用 metric 中声明的指标名称，例如 mae 对应 "@mae"。',
  "others.params.monitor": "用于早停和选择最佳权重的验证指标。支持 mae、mape、rmse。",
  "others.params.patience": "连续多少轮未改善后停止。",
  "others.params.least_epoch": "在此轮数内不累计连续未改善次数。",
}
const map: Record<string, Field> = {
  "batteryland.split.id": "split_id",
  "batteryland.clients.id": "split_id",
  "batteryland.clients.name": "client_names",
  "batteryland.onnx.id": "model_asset_id",
  "batteryland.onnx.sha256": "model_sha256",
  "batteryland.weights.sha256": "model_sha256",
  "batteryland.weights.file": "checkpoint",
  "batteryland.transfer.strategies": "transfer_strategies",
  "batteryland.federated.strategy.name": "federated_strategy",
  "batteryland.federated.strategy.parameters": "strategy_parameters",
  "model.type": "model",
  d_ff: "inner_width",
  d_model: "width",
  n_heads: "attention_heads",
  e_layers: "cycle_layers",
  d_layers: "sequence_layers",
  cycles: "early_cycles",
  early_cycle_threshold: "early_cycles",
  points: "points_per_cycle",
  charge_discharge_len: "points_per_cycle",
  charge_discharge_length: "points_per_cycle",
  lr: "learning_rate",
  max_lr: "learning_rate",
  rounds: "epochs",
}
export const normalizePath = (path: string) => path.replace(/\.\d+(?=\.|$)/g, "")
export function fieldKey(path: string) {
  const key = normalizePath(path)
  const tail = key.split(".").at(-1) ?? key
  return map[key] ?? map[tail] ?? tail
}
export function describeField(path: string, registry?: Registry) {
  const normalized = normalizePath(path)
  const key = fieldKey(path)
  const scope = normalized.split(".")[0] ?? ""
  const title = scopeLabels[scope as keyof typeof scopeLabels] ?? scope
  const description = descriptionsByPath[normalized]
  if (description) return { label: normalized === scope ? title : normalized, description, range: "" }
  if (Object.hasOwn(numberFields, key)) {
    const name = key as NumericKey
    const { label, min, max, step, initial } = numberFields[name]
    return {
      label,
      description: help[name],
      range: `范围 ${min}–${max}${step === 2 ? "，偶数" : step === 1 ? "，整数" : ""} · 默认 ${initial}`,
    }
  }
  if (Object.hasOwn(components, scope) && (normalized === scope || key === "type")) {
    return {
      label: title,
      description:
        "可用类型 " +
        definitions(scope as Scope, registry)
          .map((c) => c.type)
          .join("、"),
      range: "",
    }
  }
  const detail =
    key === "name"
      ? "组件名称全局唯一，可在其他 params 中通过带引号的 @名称 引用。"
      : key === "params"
        ? "本组件的构造参数。在下一行按 Ctrl+Space 查看可用键名。"
        : key === "device" && scope === "runtime"
          ? '使用 "@device" 引用 mate.device。'
          : (descriptions[key as keyof typeof descriptions] ?? "使用 Ctrl+Space 补全组件名、参数或引用。")
  return { label: normalized, description: detail, range: "" }
}

export interface Token {
  path: string
  key: string
  value: string
  indent: number
  line: number
  start: number
  end: number
}

/** A tolerant index for block YAML while the document is incomplete. Execution always uses the YAML parser. */
export function fieldsIn(text: string) {
  const entries = new Map<string, Token>()
  const byLine = new Map<number, Token>()
  const stack: Token[] = []
  const indices = new Map<string, number>()
  const lines = text.split("\n")
  for (const [index, line] of lines.entries()) {
    const match = /^( *)(- +)?([a-zA-Z_][\w-]*):[ \t]*/.exec(line)
    if (!match?.[3]) continue
    const indent = (match[1]?.length ?? 0) + (match[2]?.length ?? 0)
    while ((stack.at(-1)?.indent ?? -1) >= indent) stack.pop()
    let parent = stack.at(-1)?.path ?? ""
    if (match[2]) {
      const slot = (indices.get(parent) ?? -1) + 1
      indices.set(parent, slot)
      parent = `${parent}.${slot}`
      stack.push({ path: parent, key: String(slot), value: "", line: index + 1, indent: indent - 1, start: 0, end: 0 })
    }
    const key = match[3],
      path = parent ? `${parent}.${key}` : key
    const start = match[0].length
    const raw = line
      .slice(start)
      .replace(/(^|\s)#.*$/, "")
      .trimEnd()
    const token = {
      path,
      key,
      value: raw.replace(/^['"]|['"]$/g, ""),
      indent,
      line: index + 1,
      start: start + 1,
      end: start + raw.length + 1,
    }
    stack.push(token)
    entries.set(path, token)
    byLine.set(index + 1, token)
  }
  const sections = Array.from(entries.keys()).filter((path) => !path.includes("."))
  return { entries, byLine, sections }
}
