import type { Component, TrainingTask } from "../api/types"

export type ComponentState = "enabled" | "disabled" | "deleted"

/** Older catalog responses omit `state`; treat those rows as enabled. */
export function componentState(component: Component): ComponentState {
  return component.state === "disabled" || component.state === "deleted" ? component.state : "enabled"
}

export function isEnabledComponent(component: Component): boolean {
  return componentState(component) === "enabled"
}

export function enabledComponents(components: Component[]): Component[] {
  return components.filter(isEnabledComponent)
}

export function componentStateLabel(component: Component): string | null {
  const state = componentState(component)
  return state === "enabled" ? null : state === "disabled" ? "已禁用" : "已删除"
}

export type TaskShape = "train" | "finetune" | "evaluate" | "lpft" | "federated"

export type TaskOption = {
  token: string
  label: string
  type: string
  requiresCheckpoint: boolean
  evaluationOnly: boolean
}

const taskLabels: Record<string, string> = {
  batteryliferun: "训练",
  batterylifefinetune: "微调",
  batterylifeevaluate: "评估",
  batterylifefederated: "联邦训练",
  lpft: "LPFT 微调",
}

const taskTokens: Record<string, string> = {
  batteryliferun: "run",
  batterylifefinetune: "finetune",
  batterylifeevaluate: "evaluate",
  batterylifefederated: "federated",
  lpft: "lpft",
}

// Only used until the task endpoint answers, or when it fails. The backend
// remains the source of truth for registered tasks and checkpoint rules.
export const fallbackTasks: TrainingTask[] = [
  {
    type: "BatteryLifeRun",
    kind: "train",
    requires_checkpoint: false,
    evaluation_only: false,
    schema: {},
  },
  {
    type: "BatteryLifeFinetune",
    kind: "finetune",
    requires_checkpoint: true,
    evaluation_only: false,
    schema: {},
  },
  {
    type: "BatteryLifeEvaluate",
    kind: "evaluate",
    requires_checkpoint: true,
    evaluation_only: true,
    schema: {},
  },
]

const preferredOrder = [
  "batteryliferun",
  "batterylifefinetune",
  "lpft",
  "batterylifefederated",
  "batterylifeevaluate",
]

function key(value: string): string {
  return value.trim().toLocaleLowerCase()
}

export function taskLabel(type: string): string {
  return taskLabels[key(type)] ?? type
}

export function knownTask(type: string): boolean {
  return Object.hasOwn(taskLabels, key(type))
}

export function taskToken(type: string): string {
  return taskTokens[key(type)] ?? `task:${type}`
}

function catalog(tasks: TrainingTask[] | undefined): TrainingTask[] {
  return tasks?.length ? tasks : fallbackTasks
}

function descriptor(type: string, tasks: TrainingTask[] | undefined): TrainingTask | undefined {
  return tasks?.find((task) => key(task.type) === key(type))
}

function fallback(type: string): TrainingTask | undefined {
  return fallbackTasks.find((task) => key(task.type) === key(type))
}

export function taskShape(type: string, tasks?: TrainingTask[]): TaskShape {
  const name = key(type)
  if (name === "lpft") return "lpft"
  const kind = descriptor(type, tasks)?.kind ?? fallback(type)?.kind
  if (kind === "finetune") return "finetune"
  if (kind === "evaluate") return "evaluate"
  if (kind === "federated") return "federated"
  return "train"
}

export function taskRequiresCheckpoint(type: string, tasks?: TrainingTask[]): boolean {
  return descriptor(type, tasks)?.requires_checkpoint ?? fallback(type)?.requires_checkpoint ?? false
}

export function taskEvaluationOnly(type: string, tasks?: TrainingTask[]): boolean {
  return descriptor(type, tasks)?.evaluation_only ?? fallback(type)?.evaluation_only ?? false
}

export function taskRegistered(type: string, tasks?: TrainingTask[]): boolean {
  return catalog(tasks).some((task) => key(task.type) === key(type))
}

/** Task choices in a stable order: training, fine-tune, LPFT, evaluate, then others. */
export function taskOptions(tasks: TrainingTask[] | undefined, currentType: string): TaskOption[] {
  const options = [...catalog(tasks)]
    .sort((left, right) => {
      const leftRank = preferredOrder.indexOf(key(left.type))
      const rightRank = preferredOrder.indexOf(key(right.type))
      const leftOrder = leftRank === -1 ? preferredOrder.length : leftRank
      const rightOrder = rightRank === -1 ? preferredOrder.length : rightRank
      return leftOrder - rightOrder || left.type.localeCompare(right.type)
    })
    .map((task) => ({
      token: taskToken(task.type),
      label: taskLabel(task.type),
      type: task.type,
      requiresCheckpoint: task.requires_checkpoint,
      evaluationOnly: task.evaluation_only,
    }))
  if (currentType && !options.some((option) => key(option.type) === key(currentType))) {
    options.push({
      token: taskToken(currentType),
      label: taskLabel(currentType),
      type: currentType,
      requiresCheckpoint: taskRequiresCheckpoint(currentType, tasks),
      evaluationOnly: taskEvaluationOnly(currentType, tasks),
    })
  }
  return options
}

export type TaskCapability = {
  label: string
  /** Short pre-validation hint; null when the page description already covers it. */
  summary: string | null
  badge: string
  tone: "success" | "warning" | "neutral"
  note: string | null
}

type CapabilityLookup = {
  /** The task endpoint lists this task. */
  registered?: boolean
  /** A checkpoint bundle is bound to the draft. */
  checkpointSelected?: boolean
  /** The backend says this task reads a checkpoint. */
  requiresCheckpoint?: boolean
}

// Capability is still decided by the server validation receipt. This metadata
// only explains known task-specific requirements before validation.
export function taskCapability(type: unknown, options: CapabilityLookup = {}): TaskCapability {
  const name = typeof type === "string" ? type : ""
  const label = name.trim() ? taskLabel(name) : "未选择任务"
  if (options.requiresCheckpoint) {
    return options.checkpointSelected
      ? {
          label,
          summary: null,
          badge: "可运行",
          tone: "success",
          note: null,
        }
      : {
          label,
          summary: "选择权重后才能运行。",
          badge: "需选择权重",
          tone: "warning",
          note: null,
        }
  }
  if (knownTask(name)) {
    return {
      label,
      summary: null,
      badge: "可运行",
      tone: "success",
      note: null,
    }
  }
  if (options.registered) {
    return {
      label,
      summary: "已注册任务；校验通过后可提交运行。",
      badge: "已注册",
      tone: "success",
      note: null,
    }
  }
  return {
    label,
    summary: "校验后由服务端确认是否可运行。",
    badge: "待校验",
    tone: "neutral",
    note: null,
  }
}
