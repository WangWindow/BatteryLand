import type { Device, Devices } from "./devices"
import type { Purpose } from "./environments"
import type { RunState } from "./runs"

export const operationNames = {
  create: "新建",
  update: "更新",
  delete: "删除",
  import: "导入",
  export: "导出",
  restore: "恢复",
  archive: "归档",
  start: "开始",
  pause: "暂停",
  stop: "停止",
  clear: "清理",
  other: "其他",
}
export interface Operation {
  action: keyof typeof operationNames
  target: string
}

export interface LogEntry {
  id: string
  at: number
  level: "info" | "warn" | "error"
  scope: "system" | "library" | "compute" | "operation"
  message: string
  memoryOnly?: true
  operation?: Operation
}

export const changedServiceMessage = "服务版本或数据目录已切换。请先另存编辑中的内容，再重新载入工作台。"

export interface ApiError {
  message: string
  code?: "preview_expired" | "instance_changed" | "environment_required"
  purpose?: Purpose
}

export interface LogHistory {
  entries: LogEntry[]
  skipped: number
  writeFailures: number
}

export interface RunLog extends LogEntry {
  runId: string
  runNumber: number
  runName: string
  experimentId: string
  revision: number
  state: RunState
}

export interface EventHistory {
  entries: RunLog[]
  truncated: boolean
}

export interface Task {
  device: Device
  id: string
  kind: "run" | "model" | "diagnose" | "weight" | "study"
  number: number
  name: string
  state: RunState | "ready"
  message: string
  createdAt: number
  finishedAt: number | null
  epoch: number
  epochs: number
}

export type FinishedTask = (Task | (Omit<Task, "kind"> & { kind: "inspection"; sourceId: string })) & {
  finishedAt: number
}
export type HistoryGroup = "success" | "failure"
export interface TaskHistory {
  items: FinishedTask[]
  key: string
  success: number
  failure: number
}

export interface Activity extends Devices {
  parallelism: number
  at: number
  cpuModel: string
  cpuUsage: number | null
  coreUsage: (number | null)[]
  logicalCpus: number
  load: number | null
  total: number
  available: number
  dataDir: string
  workDir: string
  sharedVolume: boolean
  disk: number | null
  workDisk?: number | null
  serverRss: number
  pending: Task[]
  recent: Task[]
}

export const parallelSchema = {
  type: "object",
  additionalProperties: false,
  required: ["parallelism"],
  properties: { parallelism: { type: "integer", minimum: 1, maximum: 4 } },
} as const
