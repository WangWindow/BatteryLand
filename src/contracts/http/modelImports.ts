import type { FromSchema } from "json-schema-to-ts"

/** The client sends roles and sizes only. No client filename is used as a server path. */
export const importFiles = {
  archive: "archive.zip",
  weights: "checkpoint/model.safetensors",
  config: "config.yaml",
  scalers: "checkpoint/scalers.json",
  graph: "model.onnx",
  manifest: "manifest.json",
} as const

export type ImportRole = keyof typeof importFiles
export const importRoles = Object.keys(importFiles) as ImportRole[]
const artifactLimit = 2 * 1024 ** 3
export const modelImportSchema = {
  type: "object",
  additionalProperties: false,
  required: ["files", "trusted"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 80 },
    trusted: { const: true },
    viq: { type: "boolean" },
    files: {
      type: "array",
      minItems: 1,
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["role", "bytes"],
        properties: {
          role: { enum: importRoles },
          bytes: { type: "integer", minimum: 1, maximum: 2 * artifactLimit },
        },
      },
    },
  },
} as const
export type ImportPlan = FromSchema<typeof modelImportSchema>
export type ImportResult = { kind: "weights" | "graph"; id: string; name: string; reused: boolean }

export function importRole(filename: string): ImportRole | undefined {
  const name = filename.toLowerCase()
  if (name.endsWith(".zip")) return "archive"
  if (name.endsWith(".safetensors")) return "weights"
  if (/\.ya?ml$/.test(name)) return "config"
  if (name.endsWith("scalers.json")) return "scalers"
  if (name.endsWith(".onnx")) return "graph"
  if (name.endsWith("manifest.json")) return "manifest"
}

export function importIssue({ files, viq }: Pick<ImportPlan, "files" | "viq">) {
  const roles = new Set(files.map((file) => file.role))
  if (roles.size !== files.length) return "每种文件只需选择一份。"
  for (const { role, bytes } of files) {
    const limit =
      role === "archive" ? 2 * artifactLimit : role === "weights" || role === "graph" ? artifactLimit : 1024 ** 2
    if (bytes < 1) return `${importFiles[role]} 是空文件。`
    if (bytes > limit) return `${importFiles[role]} 超过 ${limit / 1024 ** 2} MiB。`
  }
  if (viq && (!roles.has("graph") || roles.size !== 1)) return "只有单独导入 ONNX 时才需要声明输入格式。"
  if (roles.has("archive")) return roles.size > 1 ? "一次只导入一个 ZIP 归档。" : undefined
  if (roles.has("graph") || roles.has("manifest")) {
    if (roles.has("weights") || roles.has("config") || roles.has("scalers")) return "请分开导入 ONNX 和训练权重。"
    if (!roles.has("graph")) return "请选择与清单配套的 .onnx 文件。"
    return
  }
  if (!roles.has("weights")) return "请选择 .safetensors 权重文件。"
  if (!roles.has("config") || !roles.has("scalers")) {
    const missing = [!roles.has("config") && "config.yaml", !roles.has("scalers") && "scalers.json"].filter(Boolean)
    return `请补充同一模型的 ${missing.join(" 和 ")}。`
  }
}

export interface GraphPort {
  name: string
  type: string
  shape: (string | number | null)[]
}
export interface GraphInspection {
  inputs: GraphPort[]
  outputs: GraphPort[]
  opset?: number
  reason?: string
}
export interface WeightImport {
  archive: boolean
  federated?: boolean
  tensors: number
  files: { name: string; bytes: number; digest: string }[]
}
