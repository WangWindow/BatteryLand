import type { FromSchema } from "json-schema-to-ts"
import type { predictionTarget } from "./datasets"
import type { MetricSpec } from "./experiments"
import { downloadPrefix } from "./format"
import type { GraphInspection } from "./modelImports"

/** One inference bundle per graph. Previous releases stored a ZIP per device. */
export const inferenceBundle = "onnx-export.zip"
export const deployment = {
  cpu: { legacyFile: "cpu.zip", label: "CPU", runtime: "onnxruntime" },
  cuda: { legacyFile: "gpu.zip", label: "NVIDIA CUDA", runtime: "onnxruntime-gpu[cuda,cudnn]" },
} as const
export type DeploymentTarget = keyof typeof deployment
export const deploymentTargets = Object.keys(deployment) as DeploymentTarget[]
export const exportSchema = {
  type: "object",
  additionalProperties: false,
  required: ["checkpoint"],
  properties: {
    edge_device_type: { enum: deploymentTargets },
    trusted_model_sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
    precision: { enum: ["fp32", "fp16", "int8"] },
    checkpoint: { const: "checkpoint" },
  },
} as const
export type ExportOptions = FromSchema<typeof exportSchema>
/** deeplatform 把权重保存在实验目录的 checkpoint/ 下。 */
export const checkpointName = exportSchema.properties.checkpoint.const
export type CheckpointName = typeof checkpointName
export type Precision = NonNullable<ExportOptions["precision"]>
export type ModelState = "queued" | "preparing" | "ready" | "failed" | "cancelled" | "interrupted"
export const modelFiles = ["model.onnx", "manifest.json", inferenceBundle] as const
export type ModelFile =
  | (typeof modelFiles)[number]
  | (typeof deployment)[DeploymentTarget]["legacyFile"]
  | "inference.zip"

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
  format: "batteryland.eol.onnx.v1" | "deeplatform.eol.onnx.v1"
  targets?: DeploymentTarget[]
  edge_device_type?: DeploymentTarget
  checked_on?: DeploymentTarget
  sampleCount?: number
  target_task_type: typeof predictionTarget.type
  modelSha256: string
  shape: [1, number, number, number] | [1, number, number, number, number]
  channels?: string[]
  jsonInput?: boolean
  preprocessing: string
  preprocessingSha256?: string
  input: string
  output: string
  reference?: number
  maxAbsoluteError?: number
  versions: Record<string, string>
  weightsSha256?: string
  epoch?: number | null
  runId?: string
  weightId?: string
  checkpoint?: ExportOptions["checkpoint"]
}

/** The optional phase axis separates charge and discharge samples. */
export function pointsPerCycle(shape: ModelManifest["shape"]) {
  return shape.length === 5 ? shape[2] * shape[4] : shape[3]
}

export interface ModelAsset {
  id: string
  inspection?: GraphInspection
  weightId?: string | null
  metrics?: MetricSpec[]
  name: string
  displayName: string
  precision: Precision | null
  origin: "export" | "upload"
  sourceId: string | null
  splitId: string | null
  runNumber: number | null
  sourceName: string | null
  checkpoint: ExportOptions["checkpoint"] | null
  state: ModelState
  message: string
  createdAt: number
  finishedAt: number | null
  manifest: ModelManifest | null
  files: { name: ModelFile; digest: string; bytes: number }[]
}

export function modelSource(asset: ModelAsset) {
  return asset.weightId ?? asset.sourceId
}

export function modelDownloadName(asset: ModelAsset, name: string) {
  if (name === inferenceBundle) return name
  return `${downloadPrefix({ name: asset.displayName, createdAt: asset.createdAt })}-${name}`
}
