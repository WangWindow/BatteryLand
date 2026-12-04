export type TaskCapability = {
  label: string
  summary: string
  badge: string
  note: string | null
}

// Capability is still decided by the server validation receipt. This metadata
// only explains known task-specific requirements before validation.
const knownTasks: Record<string, TaskCapability> = {
  batteryliferun: {
    label: "训练",
    summary: "使用所选数据集训练 BatteryLife 模型。",
    badge: "训练",
    note: null,
  },
  batterylifefinetune: {
    label: "微调",
    summary: "在预训练权重上继续训练。",
    badge: "需权重",
    note: "需在 YAML 中补充 mate.pretrain_path；暂不可提交运行，保存草稿不受影响。",
  },
  batterylifeevaluate: {
    label: "评估",
    summary: "加载已有权重评估。",
    badge: "需权重",
    note: "需在 YAML 中补充 mate.pretrain_path；暂不可提交运行，保存草稿不受影响。",
  },
  mytask: {
    label: "示例任务",
    summary: "注册在 DeepPlatform 中的示例任务。",
    badge: "已注册",
    note: null,
  },
}

export function taskCapability(type: unknown): TaskCapability {
  const key = typeof type === "string" ? type.toLowerCase() : ""
  if (key && knownTasks[key]) return knownTasks[key]
  return {
    label: typeof type === "string" && type.trim() ? type : "未选择任务",
    summary: "当前元数据未声明该任务能力。",
    badge: "待校验",
    note: "请先校验，以服务端回执确认是否可运行。",
  }
}
