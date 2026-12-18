import type { FromSchema } from "json-schema-to-ts"

export const maxPklBytes = 512 * 1024 ** 2
export const maxLabelBytes = 4 * 1024 ** 2
export const uploadChunkBytes = 4 * 1024 ** 2
export const maxUploadFiles = 10000
const component = { type: "string", minLength: 1, maxLength: 255 } as const
export const uploadSchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "files"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 80 },
    files: {
      type: "array",
      minItems: 1,
      maxItems: maxUploadFiles,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["group", "name", "bytes"],
        properties: { group: component, name: component, bytes: { type: "integer", minimum: 1, maximum: maxPklBytes } },
      },
    },
  },
} as const
export type UploadPlan = FromSchema<typeof uploadSchema>
export type UploadItem = UploadPlan["files"][number]
export interface UploadStatus {
  windows: boolean
  available: number
  pending: { id: string; name: string; received: number; bytes: number } | null
}

export function validPart(part: string) {
  return (
    !!part &&
    part.trim() === part &&
    !part.startsWith(".") &&
    !/[/\\\p{Cc}]/u.test(part) &&
    new TextEncoder().encode(part).length <= 255
  )
}

function windowsName(part: string) {
  return !/[<>:"|?*]|\.$/.test(part) && !/^(con(in\$|out\$)?|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part)
}

export function checkUpload(plan: UploadPlan, windows = false): string | undefined {
  if (!validPart(plan.name) || Array.from(plan.name).length > 80) return "请填写有效的数据源名称。"
  if (!plan.files.length || plan.files.length > maxUploadFiles) return "每次上传需包含 1 至 10,000 个文件。"
  const paths = new Set<string>()
  const groups = new Map<string, string>()
  let cells = 0
  for (const { name, group, bytes } of plan.files) {
    if (!validPart(group) || !validPart(name)) return "目录和文件名不能包含隐藏路径、控制字符或两端空格。"
    const path = `${group}/${name}`
    if (windows) {
      if (!windowsName(name) || !windowsName(group))
        return `Windows 不支持此目录或文件名，请重命名后再上传。涉及路径为 ${path}。`
      const key = group.toUpperCase()
      if (groups.has(key) && groups.get(key) !== group) return `Windows 无法区分分组 ${groups.get(key)} 与 ${group}。`
      groups.set(key, group)
    }
    const key = windows ? path.toUpperCase() : path
    if (paths.has(key)) return `重复的相对路径 ${path}。`
    paths.add(key)
    if (group === "Life labels") {
      if (!name.endsWith("_labels.json") || bytes <= 0 || bytes > maxLabelBytes)
        return `标签应为非空且不超过 4 MiB 的 *_labels.json 文件。请核对 ${path}。`
    } else {
      if (!/\.pkl$/i.test(name) || bytes <= 0 || bytes > maxPklBytes)
        return `仅支持非空且不超过 512 MiB 的 PKL 文件。请核对 ${path}。`
      cells++
    }
  }
  if (!cells) return "未找到分组中的 PKL 文件。"
}
