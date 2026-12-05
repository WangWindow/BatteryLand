import { isMap } from "yaml"
import type { CheckpointBundle, Validation } from "../api/types"
import { parseYamlDocument, serializeYaml } from "./config-document"

export const checkpointTasks = new Set(["batterylifefinetune", "batterylifeevaluate"])
export const scalerRoles = ["label_scaler", "life_class_scaler"] as const
export type ScalerRole = (typeof scalerRoles)[number]

export function isCheckpointTask(type: string | null | undefined): boolean {
  return checkpointTasks.has((type ?? "").toLocaleLowerCase())
}

export function checkpointFile(bundle: CheckpointBundle, role: string) {
  return bundle.files.find((item) => item.role === role)
}

export function missingScalerRoles(bundle: CheckpointBundle): ScalerRole[] {
  return scalerRoles.filter((role) => !checkpointFile(bundle, role))
}

/** Replace the model section with the recorded bundle model, keeping the user free to edit after. */
export function setModelFromCheckpoint(text: string, model: CheckpointBundle["model"]): string {
  if (!model.type || !text.trim()) return text
  const parsed = parseYamlDocument(text)
  if (parsed.error) return text
  const document = parsed.document
  const current = document.get("model")
  if (!isMap(current)) {
    document.setIn(["model"], {
      type: model.type,
      name: "model",
      ...(model.params ? { params: model.params } : {}),
    })
  } else {
    document.setIn(["model", "type"], model.type)
    if (model.params) document.setIn(["model", "params"], model.params)
  }
  return serializeYaml(document)
}

export type CheckpointDifference = {
  name?: string
  reason?: string
  expected?: unknown
  actual?: unknown
}

export type CheckpointValidation = {
  id: string
  matches: boolean
  differences: CheckpointDifference[]
  missing_scalers: string[]
}

/** The validation result exposes checkpoint details without a generated type; narrow it once. */
export function checkpointValidation(validation: Validation | null | undefined): CheckpointValidation | null {
  const raw = validation?.checkpoint
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  if (typeof value.id !== "string") return null
  const differences = Array.isArray(value.differences)
    ? value.differences.flatMap((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return []
        const difference = item as Record<string, unknown>
        return [
          {
            name: typeof difference.name === "string" ? difference.name : undefined,
            reason: typeof difference.reason === "string" ? difference.reason : undefined,
            expected: difference.expected,
            actual: difference.actual,
          },
        ]
      })
    : []
  return {
    id: value.id,
    matches: value.matches === true,
    differences,
    missing_scalers: Array.isArray(value.missing_scalers)
      ? value.missing_scalers.filter((item): item is string => typeof item === "string")
      : [],
  }
}

function shape(value: unknown): string | null {
  return Array.isArray(value) ? `[${value.join(", ")}]` : null
}

export function describeDifference(difference: CheckpointDifference): string {
  const name = difference.name?.trim() || "模型"
  if (difference.reason === "missing") return `${name} 缺失`
  if (difference.reason === "unexpected") return `${name} 多余`
  if (difference.reason === "shape") {
    const expected = shape(difference.expected)
    const actual = shape(difference.actual)
    return expected && actual ? `${name} 形状不符（期望 ${expected}，实际 ${actual}）` : `${name} 形状不符`
  }
  return difference.reason ? `${name}（${difference.reason}）` : `${name} 不匹配`
}

export function differenceSummary(differences: CheckpointDifference[], limit = 3): string {
  if (!differences.length) return ""
  const shown = differences.slice(0, limit).map(describeDifference)
  return `${shown.join("、")}${differences.length > limit ? " 等" : ""}`
}
