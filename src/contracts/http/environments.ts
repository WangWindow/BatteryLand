import type { FromSchema } from "json-schema-to-ts"

/** 两个 Python 环境：电芯曲线（数据分析）和模型训练（deeplatform 实验）。 */
export const purposes = ["reader", "training"] as const
export type Purpose = (typeof purposes)[number]
export const purposeNames = { reader: "电芯曲线", training: "模型训练" } as const

/** platform 是 deeplatform 的直接依赖，随训练环境一起安装；实验启动前核对它们。 */
export type Recommendations = Record<Purpose | "platform" | "onnx" | "federation", string[]>

/** The CPU and CUDA builds of ONNX Runtime share one Python module. Preserve a user-installed CUDA build. */
export function recommended(
  recipes: Recommendations,
  purpose: Purpose,
  includeExport = true,
  installed?: ReadonlyMap<string, string>,
) {
  if (purpose !== "training") return recipes[purpose]
  return recipes.training.filter((spec) => {
    if (!includeExport && recipes.onnx.includes(spec)) return false
    return !spec.startsWith("onnxruntime==") || !installed?.has("onnxruntime-gpu")
  })
}

export function missingPackages(specs: string[], packages: Record<string, string> = {}) {
  return specs.map((spec) => spec.split("==")[0] ?? spec).filter((name) => !packages[name])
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
const version = { type: "string", maxLength: 64, pattern: "^[0-9][a-zA-Z0-9._+!-]*$" } as const
const packageName = { type: "string", maxLength: 128, pattern: "^[a-zA-Z0-9]+(?:[-_.]+[a-zA-Z0-9]+)*$" } as const

export const createEnvironment = {
  type: "object",
  additionalProperties: false,
  required: ["name", "python"],
  properties: {
    name: environmentName,
    python: { enum: pythonVersions },
    purpose,
    cuda,
    torch: version,
    includeExport: { type: "boolean" },
  },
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
      properties: {
        action: { const: "recommend" },
        purpose,
        cuda,
        torch: version,
        align: { type: "boolean" },
        includeExport: { type: "boolean" },
      },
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
