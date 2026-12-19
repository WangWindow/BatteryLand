import type { FromSchema } from "json-schema-to-ts"

export const maxModelBytes = 32 * 1024 ** 2
export const exportSchema = {
  type: "object",
  additionalProperties: false,
  required: ["edge_device_type", "checkpoint"],
  properties: {
    edge_device_type: { const: "cpu" },
    trusted_model_sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
    precision: { enum: ["fp32", "int8"] },
    checkpoint: { const: "checkpoint" },
  },
} as const
export type ExportOptions = FromSchema<typeof exportSchema>
/** 平台把权重保存在实验目录的 checkpoint/ 下；接入平台之前的运行是 npz 文件。 */
export type CheckpointName = "checkpoint" | "best.npz" | "last.npz"
export type Precision = NonNullable<ExportOptions["precision"]>
export type ModelState = "queued" | "preparing" | "ready" | "failed" | "cancelled" | "interrupted"
export const modelFiles = ["model.onnx", "manifest.json", "cpu.zip"] as const
export type ModelFile = (typeof modelFiles)[number]

export interface Benchmark {
  architecture: string
  cpu?: string
  threads: number
  warmup: number
  repeat: number
  setupMs: number
  medianMs: number
  p95Ms: number
  /** 只有推理包里的 infer.py --benchmark 在独立进程里测量内存。 */
  memorySource?: "VmHWM" | "ru_maxrss"
  peakRssBytes?: number
}

export interface ModelManifest {
  model?: string
  precision?: Precision
  floatBytes?: number
  quantizedOperators?: number
  floatMaxAbsoluteError?: number
  sourceReference?: number
  benchmark?: Benchmark
  format: "batteryland.eol.onnx.v1"
  edge_device_type: "cpu"
  target_task_type: "eol"
  modelSha256: string
  shape: [1, number, 3, number]
  preprocessing: string
  input: string
  output: string
  reference: number
  maxAbsoluteError?: number
  versions: Record<string, string>
  weightsSha256?: string
  epoch?: number
  runId?: string
  checkpoint?: ExportOptions["checkpoint"]
}

export interface ModelAsset {
  id: string
  name: string
  precision: Precision | null
  origin: "export" | "upload"
  sourceId: string | null
  splitId: string | null
  runNumber: number | null
  checkpoint: ExportOptions["checkpoint"] | null
  state: ModelState
  message: string
  createdAt: number
  finishedAt: number | null
  manifest: ModelManifest | null
  files: { name: ModelFile; digest: string; bytes: number }[]
}
