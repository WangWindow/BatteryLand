import { components, definitions, type Scope, scopeLabels } from "../../contracts/compute/components/catalog"
import { referenceHint } from "../../contracts/compute/components/compile"
import type { Field } from "../../contracts/compute/config"
import { maxSeedRepeats } from "../../contracts/compute/transfer"
import type { Registry } from "../../contracts/http/components"
import { type NumericKey, numberFields } from "../../contracts/http/experiments"

const help: Record<NumericKey, string> = {
  early_cycles: "按采集顺序取前 N 条循环记录，原始循环号可能与序号不同。窗口需早于每块电芯的 EOL。",
  points_per_cycle: "每圈先充电后放电，两段各取一半，按采集顺序线性插值。使用电压、倍率和相对容量三个通道。",
  width: "每圈嵌入的特征维度 d_model。Transformer 要求可被注意力头数整除。",
  inner_width: "残差块与 Transformer 前馈层的中间维度 d_ff。",
  cycle_layers: "每圈的残差 MLP 层数 e_layers。",
  sequence_layers: "跨圈的残差 MLP 或 Transformer 编码层数 d_layers。",
  attention_heads: "每层自注意力并行使用的头数 n_heads，隐藏维度需能被它整除。",
  dropout: "训练时随机丢弃的神经元比例。",
  epochs: "训练轮数。有验证组时默认按所选指标选优，否则保留末轮。",
  batch_size: "每次梯度更新使用的最大样本数。",
  learning_rate: "优化器的学习率。使用 OneCycleLR 时通常引用同一个值。",
  seed: "控制权重初始化与样本顺序。数据划分种子单独保存。",
}

/** 工作台内部字段的说明。YAML 里的路径见 descriptionsByPath。 */
const descriptions: Record<Exclude<Field, NumericKey>, string> = {
  schema_version: "配置结构版本，当前为 1。与应用版本分开记录。",
  dataset_version_id: "数据集版本标识。",
  split_id: "划分标识。",
  target_task_type: "预测目标。eol 表示寿命终点，单位为圈。",
  model: "基线可选择 CPMLP 或 CPTransformer。评估和迁移需要与原网络一致。",
  device: "cuda:0 表示由工作台分配一张显卡，cuda:1 等编号指定显卡。cpu 在 CPU 上运行。",
  model_asset_id: "已检查通过的 ONNX 标识。",
  checkpoint: "deeplatform 为运行保存的 checkpoint：验证指标最好的轮次，没有验证组时是末轮。",
  evaluation_role: "评估使用的分组：validation 对应验证组，test 对应测试组。",
  weight_run_id: "包含原生网络配置和训练权重的已完成运行标识。",
  source_run_id: "迁移学习的源运行标识。",
  source_cycles: "源网络允许的最大观察窗口。目标窗口可缩短，不能超过此值。",
  source_checkpoint: "源模型实验目录里的 checkpoint。",
  transfer_strategies:
    "微调方式由任务和优化器决定：BatteryLifeFinetune 配 ALL 为全量微调，配 [head_output] 为只训练预测头，LPFT 先预测头后全量。",
  target_train_sizes: "目标域训练电芯数量列表，如 [2, 5, 10]。每档都包含从头训练的对照。",
  head_epochs: "LPFT 中只训练预测头的轮数 lp_epochs。",
  seed_repeats: `连续使用 1 至 ${maxSeedRepeats} 个种子，每档样本量均重复。`,
}

const descriptionsByPath: Record<string, string> = {
  mate: "DeepPlatform 运行参数。组件 params 中可用带引号的 @名称 引用这里的值。",
  "mate.experiment": "实验名称，也是平台实验目录名的一部分。最长 80 个字符，不能包含路径。",
  "mate.pretrain_path": `评估和微调读取的已有权重：${referenceHint}。`,
  "mate.transfer":
    "迁移对照的编排参数。微调方式由任务决定：BatteryLifeFinetune 全量或只训练预测头，LPFT 先预测头再全量。",
  "mate.transfer.target_train_sizes": "目标域训练电芯数量列表，如 [2, 5, 10]。每档都包含从头训练的对照。",
  "mate.evaluation_role": "评估使用的分组：validation 对应验证组，test 对应测试组。没有 EOL 的电芯只保留预测。",
  task: "用 type 决定本次实验任务。任务只接受 type 和 params。",
  "task.type": "BatteryLifeRun 训练，BatteryLifeEvaluate 评估，BatteryLifeFinetune 微调，LPFT 先预测头再全量微调。",
  "task.params.lp_epochs": "LPFT 第一阶段只训练预测头的轮数。第二阶段使用 ft_epochs，通常引用 @epochs。",
  "datafactory.params.dataset": "已保存划分的名称，例如 MATR-D3-S1。按 Ctrl+Space 从已有划分中选择。",
  "optimizers.params.model": '用带引号的 @名称 引用模型组件，通常为 "@model"。',
  "optimizers.params.weight_decay": "权重衰减系数，范围 0 至 1。",
  "optimizers.params.used_parameters":
    "参与训练的参数：ALL 为全部，[head_output] 只训练预测头（仅 BatteryLifeFinetune）。",
  "schedulers.params.train_epochs": '学习率调度的总轮数，可引用 "@epochs"。',
  "schedulers.params.pct_start": "学习率上升阶段所占的比例。默认 0.2。",
  "metric.params.k": "预测相对误差低于或等于 k 的样本计为准确。0.1 表示 10%。",
  "validate.params.used_metric": '引用 metric 中声明的指标名称，例如 mae 对应 "@mae"。',
  "others.params.monitor": "用于早停和选择最佳权重的验证指标。支持 mae、mape、rmse。",
  "others.params.patience": "连续多少轮未改善后停止。",
  "others.params.least_epoch": "在此轮数内不累计连续未改善次数。",
}
const map: Record<string, Field> = {
  "model.type": "model",
  d_ff: "inner_width",
  d_model: "width",
  n_heads: "attention_heads",
  e_layers: "cycle_layers",
  d_layers: "sequence_layers",
  early_cycle_threshold: "early_cycles",
  charge_discharge_len: "points_per_cycle",
  charge_discharge_length: "points_per_cycle",
  lr: "learning_rate",
  max_lr: "learning_rate",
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
