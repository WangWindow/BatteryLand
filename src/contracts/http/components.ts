import type { FromSchema } from "json-schema-to-ts"
import type { Scope } from "../compute/components/catalog"

export const uploadScopes = ["model", "loss", "optimizers", "schedulers", "hook"] as const
export type UploadScope = (typeof uploadScopes)[number]
export type ComponentState = "enabled" | "disabled" | "deleted"
export const maxSourceBytes = 256 * 1024

export interface Parameter {
  name: string
  required: boolean
  annotation?: string
  default?: string
}
export interface Declaration {
  scope: Scope
  type: string
  parameters: Parameter[]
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
  references: { id: string; name: string }[]
  versions: { digest: string; updatedAt: number; filename: string }[]
}
export type Registry = readonly Registration[]
export interface Invocation {
  type: string
  digest: string
  params: Record<string, unknown>
}
export type Extensions = Partial<Record<UploadScope, Invocation>>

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
  required: ["scope", "filename", "source"],
  properties: {
    scope: { enum: uploadScopes },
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
  return Object.fromEntries(
    uploadScopes.flatMap((scope) => {
      const component = extensions?.[scope]
      return component ? [[bindingKey(scope, component.type), component.digest]] : []
    }),
  )
}
