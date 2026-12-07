import { useQuery } from "@tanstack/react-query"
import { AlertCircle, ArrowLeft, ChevronRight, Copy, Plus, Trash2 } from "lucide-react"
import { useEffect, useId, useMemo, useRef, useState } from "react"
import { api } from "../api/client"
import type { Component } from "../api/types"
import {
  addComponent,
  type ComponentEntry,
  type ConfigComponent,
  type ConfigDocument,
  changeComponentType,
  collectComponentNames,
  collectReferences,
  type Data,
  duplicateComponentNames,
  effectiveComponentName,
  isRecord,
  listComponentEntries,
  parseYamlDocument,
  removeComponent,
  renameReferences,
  scopeNames,
  scopeShape,
  serializeYaml,
  setComponentField,
  setLinkedComponentParam,
  uniqueComponentName,
  unresolvedReferences,
} from "../lib/config-document"
import { configTitles as titles } from "../lib/config-metadata"
import { componentStateLabel, enabledComponents, isEnabledComponent } from "../lib/task-support"
import { cn } from "../lib/utils"
import { FieldEditor, MatePanel, NameInput } from "./config-sections"
import { Alert, AlertDescription } from "./ui/alert"
import { Badge } from "./ui/badge"
import { Button } from "./ui/button"
import { Field, FieldLabel } from "./ui/field"
import { NativeSelect, NativeSelectOption } from "./ui/native-select"

/** Values owned by another control on the page, shown here only for context. */
const readOnlyParams: Record<string, Set<string>> = {
  datafactory: new Set(["dataset"]),
}

const readOnlyHints: Record<string, string> = {
  "datafactory.dataset": "由上方「数据集」选择决定；改数据集请在上方重新选择。",
}

const scopeOrder = [
  "model",
  "datafactory",
  "optimizers",
  "schedulers",
  "loss",
  "metric",
  "hook",
  "runtime",
  "validate",
  "others",
]

const outlineItem =
  "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none aria-[current=true]:bg-accent aria-[current=true]:font-medium aria-[current=true]:text-accent-foreground"

const breadcrumbButton =
  "rounded-sm px-1 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"

type ParameterSchema = {
  name?: unknown
  annotation?: unknown
  required?: unknown
  has_default?: unknown
  default?: unknown
  configurable?: unknown
}

type ConfigEditorProps = {
  text: string
  components: Component[]
  devices: string[]
  devicesLoading?: boolean
  devicesError?: unknown
  onRefreshDevices?: () => void
  /** Validation can ask the outline to reveal a scope, e.g. a component limitation. */
  revealRequest?: { scope: string; nonce: number } | null
  onChange: (text: string) => void
}

export function ConfigEditor({
  text,
  components,
  devices,
  devicesLoading = false,
  devicesError,
  onRefreshDevices,
  revealRequest,
  onChange,
}: ConfigEditorProps) {
  const parsed = useMemo(() => parseYamlDocument(text), [text])
  const config = parsed.value
  const componentScopes = useMemo(() => orderScopes(scopeNames(config)), [config])

  const [focus, setFocus] = useState("mate")
  const [expanded, setExpanded] = useState<string | null>(null)
  const [newTypes, setNewTypes] = useState<Record<string, string>>({})
  const [newScope, setNewScope] = useState("")
  const [focusRequest, setFocusRequest] = useState<string | null>(null)
  const outlineRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const allNames = useMemo(() => collectComponentNames(config), [config])
  const duplicateNames = useMemo(() => duplicateComponentNames(config), [config])
  const references = useMemo(() => collectReferences(config), [config])
  const unresolved = useMemo(() => unresolvedReferences(config), [config])

  const availableScopes = useMemo(() => {
    const existing = new Set(componentScopes)
    return orderScopes(
      [...new Set(enabledComponents(components).map((item) => item.scope))].filter(
        (scope) => scope !== "mate" && scope !== "task" && !existing.has(scope),
      ),
    )
  }, [componentScopes, components])
  const scopeToAdd = newScope && availableScopes.includes(newScope) ? newScope : (availableScopes[0] ?? "")

  useEffect(() => {
    if (focus !== "mate" && !componentScopes.includes(focus)) setFocus("mate")
  }, [componentScopes, focus])

  useEffect(() => {
    if (!focusRequest) return
    outlineRefs.current[focusRequest]?.focus()
    setFocusRequest(null)
  }, [focusRequest])

  useEffect(() => {
    if (!revealRequest) return
    setFocus(revealRequest.scope)
    setExpanded(null)
    const node = outlineRefs.current[revealRequest.scope]
    node?.scrollIntoView({ behavior: "smooth", block: "nearest" })
    node?.focus()
  }, [revealRequest])

  if (parsed.error) {
    return <p className="text-sm text-destructive">{parsed.error.message}</p>
  }

  function apply(mutator: (document: ConfigDocument) => void) {
    const current = parseYamlDocument(text)
    if (current.error) return
    const document = current.document.clone()
    mutator(document)
    onChange(serializeYaml(document))
  }

  function selectScope(scope: string) {
    setFocus(scope)
    setExpanded(null)
  }

  function returnToScope(scope: string) {
    setFocus(scope)
    setExpanded(null)
    setFocusRequest(scope)
  }

  function updateMate(key: string, value: unknown) {
    apply((document) => {
      if (value === undefined) document.deleteIn(["mate", key])
      else document.setIn(["mate", key], value)
    })
  }

  function updateMateExtras(extra: Data) {
    apply((document) => {
      const mate = isRecord(config.mate) ? config.mate : {}
      document.setIn(["mate"], { ...mate, ...extra })
    })
  }

  function addEntry(scope: string) {
    const choices = componentChoices(components, scope)
    const type = newTypes[scope] ?? choices[0]?.type
    if (!type) return
    const component: ConfigComponent = {
      type,
      name: uniqueComponentName(config, type),
      params: {},
    }
    const currentShape = scopeShape(config, scope)
    const currentEntries = listComponentEntries(config, scope)
    apply((document) => addComponent(document, scope, component))
    setExpanded(currentShape === "missing" ? null : `${scope}:${currentEntries.length}`)
  }

  function addScope() {
    if (!scopeToAdd) return
    const type = componentChoices(components, scopeToAdd)[0]?.type
    if (!type) return
    apply((document) => document.setIn([scopeToAdd], { type, params: {} }))
    setFocus(scopeToAdd)
    setExpanded(null)
  }

  function duplicateEntry(scope: string, entry: ComponentEntry) {
    const name = uniqueComponentName(config, `${entry.name}_copy`)
    apply((document) =>
      addComponent(document, scope, {
        ...entry.component,
        name,
        params: isRecord(entry.component.params) ? { ...entry.component.params } : {},
      }),
    )
    const entries = listComponentEntries(config, scope)
    setExpanded(`${scope}:${entries.length}`)
  }

  function removeEntry(scope: string, index: number | null) {
    apply((document) => removeComponent(document, scope, index))
    setExpanded(null)
  }

  function rename(scope: string, index: number | null, previous: string, next: string) {
    apply((document) => {
      if (!next) {
        setComponentField(document, scope, index, "name", undefined)
        return
      }
      renameReferences(document, previous, next)
      setComponentField(document, scope, index, "name", next)
    })
  }

  function changeType(scope: string, index: number | null, nextType: string, previous: string) {
    apply((document) => changeComponentType(document, scope, index, nextType, previous))
  }

  const focusScope = focus
  const focusShape = scopeShape(config, focusScope)
  const focusEntries = listComponentEntries(config, focusScope)
  const focusIndex =
    expanded?.startsWith(`${focusScope}:`) && Number.isInteger(Number(expanded.slice(focusScope.length + 1)))
      ? Number(expanded.slice(focusScope.length + 1))
      : null
  const focusEntry =
    focusIndex === null ? undefined : focusEntries.find((entry) => entry.index === focusIndex)
  const choices = componentChoices(components, focusScope)
  const selectedNewType = newTypes[focusScope] ?? choices[0]?.type ?? ""

  return (
    <div className="grid overflow-hidden rounded-lg border border-border lg:grid-cols-[220px_minmax(0,1fr)]">
      <nav
        aria-label="配置条目"
        className="grid grid-cols-[repeat(2,minmax(0,1fr))] content-start gap-0.5 border-b border-border bg-muted/40 p-2 lg:flex lg:flex-col lg:border-r lg:border-b-0"
      >
        <button
          type="button"
          aria-current={focus === "mate" ? true : undefined}
          ref={(node) => {
            outlineRefs.current.mate = node
          }}
          onClick={() => selectScope("mate")}
          className={outlineItem}
        >
          {titles.mate}
        </button>
        {componentScopes.map((scope) => {
          const entries = listComponentEntries(config, scope)
          const duplicated = duplicateNames.has(entries[0]?.name ?? "")
          return (
            <button
              key={scope}
              type="button"
              aria-current={focus === scope ? true : undefined}
              ref={(node) => {
                outlineRefs.current[scope] = node
              }}
              onClick={() => selectScope(scope)}
              className={outlineItem}
            >
              <span className="min-w-0 truncate">{titles[scope] ?? scope}</span>
              {entries.length > 1 && (
                <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                  {entries.length}
                </Badge>
              )}
              {duplicated && (
                <span title="存在重复名称" className="text-[11px] font-semibold text-warning">
                  重复
                </span>
              )}
            </button>
          )
        })}
        {availableScopes.length > 0 && (
          <div className="col-span-2 mt-2 flex flex-col gap-1.5 border-t border-border pt-2 lg:col-span-1">
            <span className="px-1 text-[11px] text-muted-foreground">添加配置域</span>
            <div className="flex items-center gap-1.5">
              <NativeSelect
                aria-label="添加配置域"
                className="w-full"
                value={scopeToAdd}
                onChange={(event) => setNewScope(event.target.value)}
              >
                {availableScopes.map((scope) => (
                  <NativeSelectOption key={scope} value={scope}>
                    {titles[scope] ?? scope}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <Button variant="outline" size="sm" aria-label="添加配置域" onClick={addScope}>
                <Plus aria-hidden="true" />
                添加
              </Button>
            </div>
          </div>
        )}
      </nav>

      <section className="min-w-0 p-4" aria-label={`${titles[focusScope] ?? focusScope}配置`}>
        {focusScope === "mate" ? (
          <MatePanel
            value={isRecord(config.mate) ? config.mate : {}}
            devices={devices}
            devicesLoading={devicesLoading}
            devicesError={devicesError}
            onRefreshDevices={onRefreshDevices}
            onChange={updateMate}
            onExtrasChange={updateMateExtras}
          />
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold">{titles[focusScope] ?? focusScope}</h2>
                {focusShape === "list" && focusEntries.length > 0 && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    共 {focusEntries.length} 个条目；组件名称用于 @引用，可单独修改。
                  </p>
                )}
              </div>
              {choices.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <NativeSelect
                    aria-label={`${titles[focusScope] ?? focusScope}组件类型`}
                    className="w-44"
                    value={selectedNewType}
                    onChange={(event) =>
                      setNewTypes((current) => ({ ...current, [focusScope]: event.target.value }))
                    }
                  >
                    {choices.map((item) => (
                      <NativeSelectOption key={item.id} value={item.type}>
                        {item.type}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Button variant="outline" onClick={() => addEntry(focusScope)}>
                    <Plus aria-hidden="true" />
                    {focusShape === "object" ? "添加另一项" : "添加条目"}
                  </Button>
                </div>
              )}
            </div>

            {focusShape === "missing" ? (
              <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border px-4 py-8">
                <h3 className="text-sm font-semibold">尚未添加{titles[focusScope] ?? focusScope}</h3>
                {choices.length > 0 ? (
                  <Button onClick={() => addEntry(focusScope)}>从组件库添加</Button>
                ) : (
                  <p className="text-xs text-muted-foreground">该分类还没有启用的组件，可通过 YAML 编辑。</p>
                )}
              </div>
            ) : focusIndex !== null ? (
              focusEntry ? (
                <>
                  <nav aria-label="配置位置" className="mb-3 flex flex-wrap items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`返回${titles[focusScope] ?? focusScope}`}
                      onClick={() => returnToScope(focusScope)}
                    >
                      <ArrowLeft aria-hidden="true" />
                    </Button>
                    <button type="button" className={breadcrumbButton} onClick={() => returnToScope("mate")}>
                      任务配置
                    </button>
                    <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
                    <button
                      type="button"
                      className={breadcrumbButton}
                      onClick={() => returnToScope(focusScope)}
                    >
                      {titles[focusScope] ?? focusScope}
                    </button>
                    <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
                    <span aria-current="page" className="px-1 text-xs font-medium text-foreground">
                      第 {focusIndex + 1} 项
                    </span>
                  </nav>
                  <ComponentEditor
                    key={`${focusScope}:${focusEntry.index}`}
                    scope={focusScope}
                    title={titles[focusScope] ?? focusScope}
                    index={focusEntry.index}
                    component={focusEntry.component}
                    components={components}
                    names={allNames}
                    duplicates={duplicateNames}
                    references={references}
                    onParam={(name, value) =>
                      apply((document) =>
                        setLinkedComponentParam(document, focusScope, focusEntry.index, name, value),
                      )
                    }
                    onName={(next) => rename(focusScope, focusEntry.index, focusEntry.name, next)}
                    onType={(next) => changeType(focusScope, focusEntry.index, next, focusEntry.name)}
                    onRemove={() => removeEntry(focusScope, focusEntry.index)}
                  />
                </>
              ) : (
                <p className="text-sm text-muted-foreground">该条目已不存在，请重新选择。</p>
              )
            ) : focusEntries.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border px-4 py-8">
                <h3 className="text-sm font-semibold">添加{titles[focusScope] ?? focusScope}</h3>
                <p className="mt-1 text-xs text-muted-foreground">每条组件都会独立保存名称和参数。</p>
              </div>
            ) : focusShape === "object" ? (
              <ComponentEditor
                key={`${focusScope}:object`}
                scope={focusScope}
                title={titles[focusScope] ?? focusScope}
                index={null}
                component={focusEntries[0].component}
                components={components}
                names={allNames}
                duplicates={duplicateNames}
                references={references}
                onParam={(name, value) =>
                  apply((document) => setLinkedComponentParam(document, focusScope, null, name, value))
                }
                onName={(next) => rename(focusScope, null, focusEntries[0].name, next)}
                onType={(next) => changeType(focusScope, null, next, focusEntries[0].name)}
                onRemove={() => removeEntry(focusScope, null)}
              />
            ) : (
              <div className="flex flex-col gap-2">
                {focusEntries.map((entry) => {
                  const isOpen = expanded === `${focusScope}:${entry.index}`
                  const referenceCount = references.get(entry.name) ?? 0
                  const duplicated = duplicateNames.has(entry.name)
                  const paramCount = Object.keys(
                    isRecord(entry.component.params) ? entry.component.params : {},
                  ).length
                  return (
                    <div
                      className="overflow-hidden rounded-lg border border-border"
                      key={`${focusScope}:${entry.index}`}
                    >
                      <div className="flex items-center gap-2 p-1.5">
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() => setExpanded(isOpen ? null : `${focusScope}:${entry.index}`)}
                          className="flex min-w-0 flex-1 items-center rounded-md px-1.5 py-1 text-left hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">{entry.name}</span>
                            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                              <code className="font-mono">{String(entry.component.type ?? "")}</code>
                              <span>{paramCount} 个参数</span>
                              {referenceCount > 0 && <span>{referenceCount} 处引用</span>}
                              {duplicated && <span className="text-warning">名称重复</span>}
                            </span>
                          </span>
                          <ChevronRight
                            className={cn(
                              "size-4 shrink-0 text-muted-foreground transition-transform",
                              isOpen && "rotate-90",
                            )}
                            aria-hidden="true"
                          />
                        </button>
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`复制${entry.name}`}
                          onClick={() => duplicateEntry(focusScope, entry)}
                        >
                          <Copy aria-hidden="true" />
                          复制
                        </Button>
                      </div>
                      {isOpen && (
                        <div className="border-t border-border p-3">
                          <ComponentEditor
                            scope={focusScope}
                            title={titles[focusScope] ?? focusScope}
                            index={entry.index}
                            component={entry.component}
                            components={components}
                            names={allNames}
                            duplicates={duplicateNames}
                            references={references}
                            onParam={(name, value) =>
                              apply((document) =>
                                setLinkedComponentParam(document, focusScope, entry.index, name, value),
                              )
                            }
                            onName={(next) => rename(focusScope, entry.index, entry.name, next)}
                            onType={(next) => changeType(focusScope, entry.index, next, entry.name)}
                            onRemove={() => removeEntry(focusScope, entry.index)}
                          />
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            {(duplicateNames.size > 0 || unresolved.length > 0) && (
              <div className="mt-4 flex flex-col gap-2">
                {duplicateNames.size > 0 && (
                  <Alert variant="destructive">
                    <AlertCircle aria-hidden="true" />
                    <AlertDescription>
                      组件名称重复：{[...duplicateNames].join("、")}。请修改名称后再保存。
                    </AlertDescription>
                  </Alert>
                )}
                {unresolved.length > 0 && (
                  <Alert variant="destructive">
                    <AlertCircle aria-hidden="true" />
                    <AlertDescription>存在未定义的 @引用：{unresolved.join("、")}。</AlertDescription>
                  </Alert>
                )}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  )
}

function ComponentEditor({
  scope,
  title,
  index,
  component,
  components,
  names,
  duplicates,
  references,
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
    queryKey: ["component-schema", scope, type],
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

function componentChoices(components: Component[], scope: string): Component[] {
  return components
    .filter((component) => component.scope === scope && isEnabledComponent(component))
    .sort((left, right) => left.type.localeCompare(right.type))
}

function orderScopes(scopes: string[]): string[] {
  return [...scopes].sort((left, right) => {
    const leftIndex = scopeOrder.indexOf(left)
    const rightIndex = scopeOrder.indexOf(right)
    return (leftIndex < 0 ? 99 : leftIndex) - (rightIndex < 0 ? 99 : rightIndex) || left.localeCompare(right)
  })
}

function defaultHint(parameter: ParameterSchema): string | undefined {
  if (parameter.has_default === false || !Object.hasOwn(parameter, "default")) return undefined
  const value = parameter.default
  if (value === null || typeof value === "object") return undefined
  return String(value)
}
