import type { Job } from "@/api/types"

export const analysisLiveStates = new Set(["queued", "starting", "running", "pausing", "paused"])
export const activeStates = new Set(["starting", "running", "stopping", "pausing", "paused"])
export const runningStates = new Set(["starting", "running", "stopping", "pausing"])
export const autoStates = new Set(["queued", "starting", "running", "stopping", "pausing"])
export const trainStoppableStates = new Set(["queued", "starting", "running", "stopping"])
export const cancellableStates = new Set(["queued", "starting", "running", "pausing", "paused"])

/** Queue slices the cleanup actions can sweep; running and waiting jobs are never offered. */
export const clearCategories = {
  finished: { title: "清理已完成任务", noun: "已完成的任务" },
  abnormal: { title: "清理异常任务", noun: "异常任务（失败、已停止、已取消、需检查）" },
} as const
export type ClearCategory = keyof typeof clearCategories

export function autoRefreshJob(job: Job): boolean {
  return autoStates.has(job.state)
}

export function jobRank(job: Job): number {
  if (job.state === "queued") return 0
  if (activeStates.has(job.state)) return 1
  return 2
}

export function timestamp(value: string | null): number {
  const parsed = Date.parse(value ?? "")
  return Number.isFinite(parsed) ? parsed : 0
}

export function deviceName(value: string | null): string {
  return value && value !== "auto" ? value : "自动"
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function pauseReason(state: string): string {
  if (state === "queued") return "任务尚未开始运行。"
  if (state === "starting") return "任务正在启动。"
  if (state === "pausing") return "任务正在暂停。"
  if (state === "paused") return "任务已暂停。"
  return "当前状态不能暂停。"
}

export function resumeReason(state: string): string {
  if (state === "queued") return "任务仍在排队，尚未开始。"
  if (state === "starting") return "任务正在启动。"
  if (state === "running") return "任务正在运行，无需继续。"
  if (state === "pausing") return "任务正在暂停，请稍候。"
  return "只有已暂停的任务可以继续。"
}
