import { useQuery } from "@tanstack/react-query"
import { AlertCircle, Trash2 } from "lucide-react"
import { useEffect, useId, useState } from "react"
import { api } from "../../api/client"
import type { Component } from "../../api/types"
import { Alert, AlertDescription } from "../../components/ui/alert"
import { Button } from "../../components/ui/button"
import { Field, FieldLabel } from "../../components/ui/field"
import { Input } from "../../components/ui/input"
import { NativeSelect, NativeSelectOption } from "../../components/ui/native-select"
import { type ConfigComponent, effectiveComponentName, isRecord } from "../../lib/config-document"
import { qk } from "../../lib/query-keys"
import { componentStateLabel, isEnabledComponent } from "../../lib/task-support"
import { defaultHint } from "./annotations"
import { FieldEditor } from "./parameter-field"

/** Values owned by another control on the card, shown here only for context. */
const readOnlyParams: Record<string, Set<string>> = {
  datafactory: new Set(["dataset"]),
}

const readOnlyHints: Record<string, string> = {
  "datafactory.dataset": "由「数据」里的数据集选择决定；改数据集请回到「数据」分类。",
}

export type ParameterSchema = {
  name?: unknown
  annotation?: unknown
  required?: unknown
  has_default?: unknown
  default?: unknown
  configurable?: unknown
}

export function ComponentEditor({
  scope,
  title,
  index,
  component,
  components,
  names,
  duplicates,
  references,
  referenceOptions,
  datasetNames,
  onParam,
  onName,
  onType,
  onRemove,
}: {
  scope: string
  title: string
  index: number | null
  component: ConfigComponent
  components: Component[]
  names: string[]
  duplicates: Set<string>
  references: Map<string, number>
  /** @-reference candidates for text datalists. */
  referenceOptions: string[]
  datasetNames: string[]
  onParam: (name: string, value: unknown) => void
  onName: (name: string) => void
  onType: (type: string) => void
  onRemove: () => void
}) {
  const idPrefix = useId()
  const type = typeof component.type === "string" ? component.type : ""
  const params = isRecord(component.params) ? component.params : {}
  const currentName = effectiveComponentName(component, scope, index !== null)
  const explicitName = typeof component.name === "string" ? component.name : ""
  const referenceCount = references.get(currentName) ?? 0
  const choices = componentChoices(components, scope)
  const knownType = choices.some((item) => item.type.toLowerCase() === type.toLowerCase())
  const selectedEntry = choices.find((item) => item.type.toLowerCase() === type.toLowerCase())
  const catalogEntry = components.find(
    (item) => item.scope === scope && item.type.toLowerCase() === type.toLowerCase(),
  )
  const stateLabel = catalogEntry ? componentStateLabel(catalogEntry) : null
  const selectedType = selectedEntry?.type ?? catalogEntry?.type ?? type
  const unavailableLabel = stateLabel
    ? `${catalogEntry?.type ?? type}（${stateLabel}，参数原样保留）`
    : `${type}（未注册，参数原样保留）`
  const embeddedSchema = isRecord(selectedEntry?.schema) ? selectedEntry.schema : null
  const embeddedParams = Array.isArray(embeddedSchema?.params)
    ? (embeddedSchema.params as ParameterSchema[])
    : null
  const schemaQuery = useQuery({
    queryKey: qk.componentSchema(scope, type),
    queryFn: ({ signal }) => api.componentSchema(scope, type, signal),
    enabled: Boolean(type) && embeddedParams === null,
    staleTime: 300_000,
  })
  const schema = embeddedParams !== null ? embeddedSchema : schemaQuery.data
  const schemaParams =
    isRecord(schema) && Array.isArray(schema.params) ? (schema.params as ParameterSchema[]) : []
  const visibleParams = schemaParams.filter(
    (parameter) => parameter.configurable !== false && typeof parameter.name === "string",
  )
  const parameterNames = new Set(visibleParams.map((parameter) => String(parameter.name)))
  const extras = Object.entries(params).filter(([name]) => !parameterNames.has(name))
  const schemaLoading = embeddedParams === null && schemaQuery.isPending
  const schemaError = schemaQuery.error
  const [pendingType, setPendingType] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState(false)
  const takenNames = new Set(names.filter((name) => name !== currentName))
  const datalist = [...referenceOptions, ...datasetNames.map((name) => name)]

  function requestType(next: string) {
    if (next.toLowerCase() === type.toLowerCase()) return
    if (Object.keys(params).length > 0) {
      setPendingType(next)
      return
    }
    onType(next)
  }

  function requestRemove() {
    if (referenceCount > 0) setPendingDelete(true)
    else onRemove()
  }

  return (
    <div className="flex flex-col gap-4">
      {index !== null && <h3 className="text-sm font-semibold">{`${title} ${index + 1}`}</h3>}
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-type`}>组件类型</FieldLabel>
          <NativeSelect
            id={`${idPrefix}-type`}
            aria-label="组件类型"
            value={selectedType}
            onChange={(event) => requestType(event.target.value)}
          >
            {!knownType && type && (
              <NativeSelectOption value={selectedType}>{unavailableLabel}</NativeSelectOption>
            )}
            {choices.map((item) => (
              <NativeSelectOption key={item.id} value={item.type}>
                {item.type}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        {(index !== null || explicitName || referenceCount > 0 || duplicates.has(currentName)) && (
          <Field>
            <FieldLabel htmlFor={`component-name-${scope}-${index ?? "single"}`}>配置名称</FieldLabel>
            <NameInput
              id={`component-name-${scope}-${index ?? "single"}`}
              value={explicitName || currentName}
              required={index !== null}
              takenNames={takenNames}
              onCommit={onName}
            />
          </Field>
        )}
      </div>

      {pendingType && (
        <Alert>
          <AlertCircle aria-hidden="true" />
          <AlertDescription>
            <span>更换为 {pendingType} 会重置当前参数。</span>
            <span className="mt-2 flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={() => {
                  onType(pendingType)
                  setPendingType(null)
                }}
              >
                确认更换
              </Button>
              <Button variant="outline" size="sm" onClick={() => setPendingType(null)}>
                取消
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      )}

      {schemaLoading && <p className="text-xs text-muted-foreground">正在读取组件参数定义…</p>}
      {schemaError && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          无法读取组件参数：{schemaError.message}
          <Button variant="outline" size="sm" onClick={() => schemaQuery.refetch()}>
            重试
          </Button>
        </div>
      )}

      {visibleParams.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          {visibleParams.map((parameter) => {
            const name = String(parameter.name)
            const present = Object.hasOwn(params, name)
            return (
              <FieldEditor
                key={name}
                label={`${name}${parameter.required ? " · 必填" : ""}`}
                annotation={parameter.annotation}
                value={present ? params[name] : undefined}
                placeholder={defaultHint(parameter)}
                readOnly={readOnlyParams[scope]?.has(name)}
                hint={readOnlyHints[`${scope}.${name}`]}
                datalist={datalist}
                onChange={(value) => onParam(name, value)}
              />
            )
          })}
        </div>
      )}

      {extras.length > 0 && (
        <div className="rounded-lg border border-border bg-muted/20 p-3">
          <h3 className="text-sm font-semibold">其他参数</h3>
          <p className="mt-1 text-xs text-muted-foreground">这些字段不在组件定义中，会按当前值原样保留。</p>
          <div className="mt-3 grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            {extras.map(([name, value]) => (
              <FieldEditor
                key={name}
                label={name}
                value={value}
                readOnly={readOnlyParams[scope]?.has(name)}
                hint={readOnlyHints[`${scope}.${name}`]}
                datalist={datalist}
                onChange={(next) => onParam(name, next)}
              />
            ))}
          </div>
        </div>
      )}

      {!schemaLoading && !schemaError && visibleParams.length === 0 && extras.length === 0 && (
        <p className="text-xs text-muted-foreground">
          {type ? "该组件没有可发现的参数定义。" : "请选择组件类型。"}现有字段会保留。
        </p>
      )}
      {referenceCount > 0 && (
        <p className="text-xs text-muted-foreground">
          当前名称被 {referenceCount} 处 @引用 使用，改名会自动同步引用。
        </p>
      )}

      <div className="border-t border-border pt-4">
        {pendingDelete ? (
          <div className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            删除后会有 {referenceCount} 个 @引用 失效。
            <Button variant="destructive" size="sm" onClick={onRemove}>
              仍然删除
            </Button>
            <Button variant="outline" size="sm" onClick={() => setPendingDelete(false)}>
              取消
            </Button>
          </div>
        ) : (
          <Button variant="destructive" onClick={requestRemove}>
            <Trash2 aria-hidden="true" />
            {index === null ? "删除此配置域" : "删除此条目"}
          </Button>
        )}
      </div>
    </div>
  )
}

/** Component name editor with duplicate protection; commits on blur or Enter. */
function NameInput({
  id,
  value,
  required,
  takenNames,
  onCommit,
}: {
  id: string
  value: string
  required: boolean
  takenNames: Set<string>
  onCommit: (name: string) => void
}) {
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState("")

  useEffect(() => {
    setDraft(value)
    setError("")
  }, [value])

  function commit() {
    const next = draft.trim()
    if (!next) {
      if (required) {
        setError("列表条目的名称不能为空。")
        return
      }
      setError("")
      onCommit("")
      return
    }
    if (next !== value && takenNames.has(next)) {
      setError("名称已被其他组件使用。")
      return
    }
    setError("")
    onCommit(next)
  }

  return (
    <>
      <Input
        id={id}
        aria-label="配置名称"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value)
          setError("")
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit()
        }}
      />
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </>
  )
}

function componentChoices(components: Component[], scope: string): Component[] {
  return components
    .filter((component) => component.scope === scope && isEnabledComponent(component))
    .sort((left, right) => left.type.localeCompare(right.type))
}
