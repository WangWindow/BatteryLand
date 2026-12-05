import type { Component } from "../api/types"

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

export type TaskCapability = {
  label: string
  summary: string
  badge: string
  tone: "success" | "warning" | "neutral"
  note: string | null
}

type CapabilityLookup = {
  /** The component catalog lists this task, but it has no built-in description. */
  registered?: boolean
  /** A checkpoint bundle is bound to the draft. */
  checkpointSelected?: boolean
}

const checkpointTaskNames: Record<string, string> = {
  batterylifefinetune: "微调",
  batterylifeevaluate: "评估",
}

// Capability is still decided by the server validation receipt. This metadata
// only explains known task-specific requirements before validation.
const knownTasks: Record<string, TaskCapability> = {
  batteryliferun: {
    label: "训练",
    summary: "校验通过后可保存并提交运行。",
    badge: "可运行",
    tone: "success",
    note: null,
  },
  mytask: {
    label: "示例任务",
    summary: "已注册任务；校验通过后可提交运行。",
    badge: "已注册",
    tone: "success",
    note: null,
  },
}

export function taskCapability(type: unknown, options: CapabilityLookup = {}): TaskCapability {
  const key = typeof type === "string" ? type.toLowerCase() : ""
  if (key && knownTasks[key]) return knownTasks[key]
  const checkpointLabel = key ? checkpointTaskNames[key] : undefined
  if (checkpointLabel) {
    return options.checkpointSelected
      ? {
          label: checkpointLabel,
          summary: "校验通过后可保存并提交运行。",
          badge: "可运行",
          tone: "success",
          note: null,
        }
      : {
          label: checkpointLabel,
          summary: "选择权重后才能运行。",
          badge: "需选择权重",
          tone: "warning",
          note: null,
        }
  }
  if (options.registered) {
    return {
      label: typeof type === "string" && type.trim() ? type : "未选择任务",
      summary: "已注册任务；校验通过后可提交运行。",
      badge: "已注册",
      tone: "success",
      note: null,
    }
  }
  return {
    label: typeof type === "string" && type.trim() ? type : "未选择任务",
    summary: "校验后由服务端确认是否可运行。",
    badge: "待校验",
    tone: "neutral",
    note: null,
  }
}
