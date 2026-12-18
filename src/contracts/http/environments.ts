import type { FromSchema } from "json-schema-to-ts"

export const purposes = ["reader", "inference", "training"] as const
export type Purpose = (typeof purposes)[number]
export const purposeNames = { reader: "电芯曲线", inference: "ONNX 推理", training: "模型训练" } as const

export const trainingExtras = ["weights", "federation", "projection", "export"] as const
export type TrainingExtra = (typeof trainingExtras)[number]
export const extraNames = {
  weights: "Safetensors 权重导入",
  federation: "Flower 联邦模拟",
  projection: "模型特征投影",
  export: "ONNX 导出",
} as const
export type Recommendations = Record<Purpose | TrainingExtra, string[]>

export function recommended(recipes: Recommendations, purpose: Purpose, extras: TrainingExtra[] = []) {
  return purpose === "training" ? [...recipes.training, ...extras.flatMap((key) => recipes[key])] : recipes[purpose]
}

export function missingExtras(specs: string[], packages: Record<string, string> = {}) {
  return specs.map((spec) => spec.split("==")[0] ?? spec).filter((name) => !packages[name])
}

export function extraIssue(extra: TrainingExtra, missing?: string[]) {
  if (missing?.length)
    return `缺少 ${missing.join("、")}。请在“环境 → 模型训练”安装“${extraNames[extra]}”的依赖并重新检查。`
}

// These are Python minor versions supported by the worker and the recommended wheels.
export const pythonVersions = ["3.14", "3.13", "3.12"] as const
export const cudaBuilds = ["cu132", "cu130", "cu129", "cu128", "cu126"] as const
export type CudaBuild = (typeof cudaBuilds)[number]

export function cudaName(build: CudaBuild) {
  return `CUDA ${build.slice(2, 4)}.${build.slice(4)}`
}

export const environmentName = {
  type: "string",
  minLength: 1,
  maxLength: 64,
  pattern: "^[^\\x00-\\x1f\\x7f]+$",
} as const
export const environmentId = { type: "string", pattern: "^[0-9a-f]{32}$" } as const
const path = { type: "string", minLength: 1, maxLength: 2048, pattern: "^[^\\x00-\\x1f]+$" } as const
const purpose = { enum: purposes } as const
const cuda = { enum: cudaBuilds } as const
const extras = {
  type: "array",
  items: { enum: trainingExtras },
  uniqueItems: true,
  maxItems: trainingExtras.length,
} as const
const version = { type: "string", maxLength: 64, pattern: "^[0-9][a-zA-Z0-9._+!-]*$" } as const
const packageName = { type: "string", maxLength: 128, pattern: "^[a-zA-Z0-9]+(?:[-_.]+[a-zA-Z0-9]+)*$" } as const

export const createEnvironment = {
  type: "object",
  additionalProperties: false,
  required: ["name", "python"],
  properties: { name: environmentName, python: { enum: pythonVersions }, purpose, cuda, torch: version, extras },
} as const
export type CreateEnvironment = FromSchema<typeof createEnvironment>

export const importEnvironment = {
  type: "object",
  additionalProperties: false,
  required: ["name", "path"],
  properties: { name: environmentName, path },
} as const
export type ImportEnvironment = FromSchema<typeof importEnvironment>

export const renameEnvironment = {
  type: "object",
  additionalProperties: false,
  required: ["name"],
  properties: { name: environmentName },
} as const

export const assignEnvironment = {
  type: "object",
  additionalProperties: false,
  required: ["purpose", "id"],
  properties: { purpose, id: { anyOf: [environmentId, { type: "null" }] } },
} as const
export type AssignEnvironment = FromSchema<typeof assignEnvironment>

export const changePackages = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["action", "purpose"],
      properties: { action: { const: "recommend" }, purpose, cuda, torch: version, extras, align: { type: "boolean" } },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["action", "name"],
      properties: { action: { enum: ["install", "upgrade"] }, name: packageName, version, cuda },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["action", "name"],
      properties: { action: { const: "uninstall" }, name: packageName },
    },
  ],
} as const
export type ChangePackages = FromSchema<typeof changePackages>

export interface PythonPackage {
  name: string
  version: string
}

export interface PythonCandidate {
  path: string
  source: string
}

export interface PythonEntry {
  id: string
  name: string
  path: string
  python: string
  kind: "managed" | "venv" | "conda" | "system"
  available: boolean
  canDeleteFiles: boolean
  writable: boolean
}

export interface EnvironmentOperation {
  id: string
  environment: string
  purpose?: Purpose
  title: string
  state: "running" | "cancelling" | "cancelled" | "failed" | "succeeded"
  detail: string
  startedAt: number
  finishedAt: number | null
}

export function changingEnvironment(operation?: EnvironmentOperation | null) {
  return operation?.state === "running" || operation?.state === "cancelling"
}

export interface EnvironmentCatalog {
  windows: boolean
  canInstall: boolean
  entries: PythonEntry[]
  selected: Record<Purpose, string | null>
  recommendations: Recommendations
  operation: EnvironmentOperation | null
}

export function packageKey(name: string) {
  return name.toLowerCase().replace(/[-_.]+/g, "-")
}
