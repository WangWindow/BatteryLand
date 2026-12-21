import type { Schema } from "@cfworker/json-schema"
import type { FromSchema } from "json-schema-to-ts"

export type ComponentState = "enabled" | "disabled" | "deleted"
export const maxSourceBytes = 256 * 1024

export interface MetricDisplay {
  label?: string
  statistic?: string
  relative_tolerance?: string
  minimum?: number
  maximum?: number
  unit: string
  scale: number
  higher: boolean
}
export interface Parameter {
  name: string
  required: boolean
  annotation?: string
  constraint?: Schema
  default?: string
}
export interface Declaration {
  scope: string
  type: string
  parameters: Parameter[]
  acceptsExtraParams?: boolean
  inherited?: boolean
  methods?: string[]
  schema?: Schema
  capabilities?: string[]
  acceptsCurveMask?: boolean
  pointsPerCycle?: number
  preprocessing?: string
  channels?: string[]
  headParameters?: string[]
  metricDisplay?: MetricDisplay
  exportProfiles?: Record<string, string[]>
  task?: { kind: "train" | "evaluate" | "transfer"; staged: boolean; requires: string[] }
  summary: string
  symbol: string
}
export interface Registration extends Declaration {
  origin: "builtin" | "uploaded"
  digest: string
  key: string
  filename: string
  state: ComponentState
  updatedAt: number | null
}
export interface ComponentDetails extends Registration {
  source: string
  members: string[]
  references: { id: string; name: string }[]
  archivedReferences: { id: string; name: string }[]
  versions: { digest: string; updatedAt: number; filename: string }[]
}
export type Registry = readonly Registration[]
export interface Invocation {
  type: string
  digest: string
  params: Record<string, unknown>
  scope?: string
}
/** Keep the original first instance keys (notably model) for archived runs. */
export type Extensions = Record<string, Invocation | undefined>

const key = { type: "string", pattern: "^[0-9a-f]{64}$" } as const
export const setComponentStateSchema = {
  type: "object",
  additionalProperties: false,
  required: ["key", "state"],
  properties: { key, state: { enum: ["enabled", "disabled", "deleted"] } },
} as const
export type SetComponentState = FromSchema<typeof setComponentStateSchema>
export const uploadComponentSchema = {
  type: "object",
  additionalProperties: false,
  required: ["filename", "source"],
  properties: {
    scope: { type: "string", minLength: 1, maxLength: 128 },
    filename: { type: "string", minLength: 4, maxLength: 160 },
    source: { type: "string", minLength: 1, maxLength: maxSourceBytes },
    key,
  },
} as const
export type UploadComponent = FromSchema<typeof uploadComponentSchema>

export function bindingKey(scope: string, type: string) {
  return `${scope.toLowerCase()}/${type.toLowerCase()}`
}

export function extensionDigests(extensions?: Extensions) {
  const pins = new Map<string, string>()
  for (const [name, component] of Object.entries(extensions ?? {})) {
    if (component) pins.set(bindingKey(component.scope ?? name, component.type), component.digest)
  }
  return Object.fromEntries([...pins].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

/** Older drafts serialized pins in a fixed scope order. Compare bindings independently. */
export function samePins(stored: string, pins: Record<string, string>) {
  try {
    const saved = JSON.parse(stored)
    return (
      saved &&
      typeof saved === "object" &&
      !Array.isArray(saved) &&
      Object.keys(saved).length === Object.keys(pins).length &&
      Object.entries(pins).every(([key, digest]) => saved[key] === digest)
    )
  } catch {
    return false
  }
}
