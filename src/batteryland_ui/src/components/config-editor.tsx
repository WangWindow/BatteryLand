import { CopyIcon, PlusIcon, TrashIcon } from "@primer/octicons-react"
import { Button, FormControl, Select } from "@primer/react"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useMemo, useState } from "react"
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
  setComponentParam,
  uniqueComponentName,
  unresolvedReferences,
} from "../lib/config-document"
import { configTitles as titles } from "../lib/config-metadata"
import { taskCapability } from "../lib/task-support"
import { FieldEditor, MatePanel, NameInput, TaskPanel } from "./config-sections"

const scopeOrder = [
  "task",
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
  onChange: (text: string) => void
}

export function ConfigEditor({
  text,
  components,
  devices,
  devicesLoading = false,
  devicesError,
  onRefreshDevices,
  onChange,
}: ConfigEditorProps) {
  const parsed = useMemo(() => parseYamlDocument(text), [text])
  const config = parsed.value
  const componentScopes = useMemo(() => orderScopes(scopeNames(config)), [config])

  const [focus, setFocus] = useState("mate")
  const [expanded, setExpanded] = useState<string | null>(null)
  const [newTypes, setNewTypes] = useState<Record<string, string>>({})
  const [newScope, setNewScope] = useState("")

  const allNames = useMemo(() => collectComponentNames(config), [config])
  const duplicateNames = useMemo(() => duplicateComponentNames(config), [config])
  const references = useMemo(() => collectReferences(config), [config])
  const unresolved = useMemo(() => unresolvedReferences(config), [config])

  const availableScopes = useMemo(() => {
    const existing = new Set(componentScopes)
    return orderScopes(
      [...new Set(components.map((item) => item.scope))].filter(
        (scope) => scope !== "mate" && scope !== "task" && !existing.has(scope),
      ),
    )
  }, [componentScopes, components])
  const scopeToAdd = newScope && availableScopes.includes(newScope) ? newScope : (availableScopes[0] ?? "")

  useEffect(() => {
    if (focus !== "mate" && focus !== "task" && !componentScopes.includes(focus)) setFocus("mate")
  }, [componentScopes, focus])

  if (parsed.error) {
    return <p className="error-notice">{parsed.error.message}</p>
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

  function updateTaskType(type: string) {
    apply((document) => {
      if (!isRecord(config.task)) document.setIn(["task"], { type })
      else document.setIn(["task", "type"], type)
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
    <div className="config-workspace">
      <nav className="config-outline" aria-label="配置条目">
        <button
          type="button"
          aria-current={focus === "mate" ? true : undefined}
          onClick={() => selectScope("mate")}
        >
          {titles.mate}
        </button>
        <button
          type="button"
          aria-current={focus === "task" ? true : undefined}
          onClick={() => selectScope("task")}
        >
          {titles.task}
          <span className="outline-note">{taskCapability(taskType(config)).label}</span>
        </button>
        {componentScopes.map((scope) => {
          const entries = listComponentEntries(config, scope)
          return (
            <button
              key={scope}
              type="button"
              aria-current={focus === scope ? true : undefined}
              onClick={() => selectScope(scope)}
            >
              <span>{titles[scope] ?? scope}</span>
              {entries.length > 1 && <span className="outline-count">{entries.length}</span>}
              {duplicateNames.has(entries[0]?.name ?? "") && <span className="outline-warn">!</span>}
            </button>
          )
        })}
        {availableScopes.length > 0 && (
          <div className="config-add-scope">
            <Select
              aria-label="添加配置域"
              value={scopeToAdd}
              onChange={(event) => setNewScope(event.target.value)}
            >
              {availableScopes.map((scope) => (
                <Select.Option key={scope} value={scope}>
                  {titles[scope] ?? scope}
                </Select.Option>
              ))}
            </Select>
            <Button size="small" leadingVisual={PlusIcon} onClick={addScope}>
              添加
            </Button>
          </div>
        )}
      </nav>

      <section className="config-properties" aria-label={`${titles[focusScope] ?? focusScope}配置`}>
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
        ) : focusScope === "task" ? (
          <TaskPanel
            value={isRecord(config.task) ? config.task : {}}
            components={components}
            onChange={updateTaskType}
          />
        ) : (
          <>
            <div className="section-title">
              <div>
                <h2>{titles[focusScope] ?? focusScope}</h2>
                {focusShape === "list" && focusEntries.length > 0 && (
                  <p className="subtle">共 {focusEntries.length} 个条目；组件名称用于 @引用，可单独修改。</p>
                )}
              </div>
              {choices.length > 0 && (
                <div className="config-add-entry">
                  <Select
                    aria-label={`${titles[focusScope] ?? focusScope}组件类型`}
                    value={selectedNewType}
                    onChange={(event) =>
                      setNewTypes((current) => ({ ...current, [focusScope]: event.target.value }))
                    }
                  >
                    {choices.map((item) => (
                      <Select.Option key={item.id} value={item.type}>
                        {item.type}
                      </Select.Option>
                    ))}
                  </Select>
                  <Button leadingVisual={PlusIcon} onClick={() => addEntry(focusScope)}>
                    {focusShape === "object" ? "添加另一项" : "添加条目"}
                  </Button>
                </div>
              )}
            </div>

            {focusShape === "missing" ? (
              <div className="empty">
                <h3>尚未添加{titles[focusScope] ?? focusScope}</h3>
                {choices.length > 0 ? (
                  <Button onClick={() => addEntry(focusScope)}>从组件库添加</Button>
                ) : (
                  <p className="subtle">组件目录不可用，暂时只能通过 YAML 编辑。</p>
                )}
              </div>
            ) : focusIndex !== null ? (
              focusEntry ? (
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
                      setComponentParam(document, focusScope, focusEntry.index, name, value),
                    )
                  }
                  onName={(next) => rename(focusScope, focusEntry.index, focusEntry.name, next)}
                  onType={(next) => changeType(focusScope, focusEntry.index, next, focusEntry.name)}
                  onRemove={() => removeEntry(focusScope, focusEntry.index)}
                />
              ) : (
                <p className="subtle">该条目已不存在，请重新选择。</p>
              )
            ) : focusEntries.length === 0 ? (
              <div className="empty">
                <h3>添加{titles[focusScope] ?? focusScope}</h3>
                <p className="subtle">每条组件都会独立保存名称和参数。</p>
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
                  apply((document) => setComponentParam(document, focusScope, null, name, value))
                }
                onName={(next) => rename(focusScope, null, focusEntries[0].name, next)}
                onType={(next) => changeType(focusScope, null, next, focusEntries[0].name)}
                onRemove={() => removeEntry(focusScope, null)}
              />
            ) : (
              <div className="component-entry-list">
                {focusEntries.map((entry) => {
                  const isOpen = expanded === `${focusScope}:${entry.index}`
                  const referenceCount = references.get(entry.name) ?? 0
                  const duplicated = duplicateNames.has(entry.name)
                  return (
                    <div className="component-entry" key={`${focusScope}:${entry.index}`}>
                      <div className="component-entry-summary">
                        <button
                          type="button"
                          className="component-entry-toggle"
                          aria-expanded={isOpen}
                          onClick={() => setExpanded(isOpen ? null : `${focusScope}:${entry.index}`)}
                        >
                          <span className="component-entry-name">{entry.name}</span>
                          <code className="component-entry-type">{String(entry.component.type ?? "")}</code>
                          <span className="component-entry-meta">
                            {
                              Object.keys(isRecord(entry.component.params) ? entry.component.params : {})
                                .length
                            }{" "}
                            个参数
                          </span>
                          {referenceCount > 0 && (
                            <span className="component-entry-meta">{referenceCount} 处引用</span>
                          )}
                          {duplicated && <span className="component-entry-warn">名称重复</span>}
                        </button>
                        <Button
                          size="small"
                          leadingVisual={CopyIcon}
                          aria-label={`复制${entry.name}`}
                          onClick={() => duplicateEntry(focusScope, entry)}
                        >
                          复制
                        </Button>
                      </div>
                      {isOpen && (
                        <div className="component-entry-body">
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
                                setComponentParam(document, focusScope, entry.index, name, value),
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
              <div className="config-issues">
                {duplicateNames.size > 0 && (
                  <p className="error-notice">
                    组件名称重复：{[...duplicateNames].join("、")}。请修改名称后再保存。
                  </p>
                )}
                {unresolved.length > 0 && (
                  <p className="error-notice">存在未定义的 @引用：{unresolved.join("、")}。</p>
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
  const type = typeof component.type === "string" ? component.type : ""
  const params = isRecord(component.params) ? component.params : {}
  const currentName = effectiveComponentName(component, scope, index !== null)
  const explicitName = typeof component.name === "string" ? component.name : ""
  const referenceCount = references.get(currentName) ?? 0
  const choices = componentChoices(components, scope)
  const knownType = choices.some((item) => item.type.toLowerCase() === type.toLowerCase())
  const selectedEntry = choices.find((item) => item.type.toLowerCase() === type.toLowerCase())
  const selectedType = selectedEntry?.type ?? type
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
    <div className="form-stack">
      {index !== null && <h3 className="entry-title">{`${title} ${index + 1}`}</h3>}
      <div className="property-grid">
        <FormControl>
          <FormControl.Label>组件类型</FormControl.Label>
          <Select
            aria-label="组件类型"
            value={selectedType}
            onChange={(event) => requestType(event.target.value)}
          >
            {!knownType && type && <Select.Option value={type}>{type}（未注册，参数原样保留）</Select.Option>}
            {choices.map((item) => (
              <Select.Option key={item.id} value={item.type}>
                {item.type}
              </Select.Option>
            ))}
          </Select>
        </FormControl>
        {(index !== null || explicitName || referenceCount > 0 || duplicates.has(currentName)) && (
          <div className="property-field">
            <label className="property-label" htmlFor={`component-name-${scope}-${index ?? "single"}`}>
              配置名称
            </label>
            <NameInput
              id={`component-name-${scope}-${index ?? "single"}`}
              value={explicitName || currentName}
              required={index !== null}
              takenNames={takenNames}
              onCommit={onName}
            />
          </div>
        )}
      </div>

      {pendingType && (
        <div className="notice" role="status">
          更换为 {pendingType} 会重置当前参数。
          <Button
            size="small"
            onClick={() => {
              onType(pendingType)
              setPendingType(null)
            }}
          >
            确认更换
          </Button>
          <Button size="small" onClick={() => setPendingType(null)}>
            取消
          </Button>
        </div>
      )}

      {schemaLoading && <p className="property-help">正在读取组件参数定义…</p>}
      {schemaError && (
        <p className="error-notice" role="alert">
          无法读取组件参数：{schemaError.message}
          <Button size="small" onClick={() => schemaQuery.refetch()}>
            重试
          </Button>
        </p>
      )}

      {visibleParams.length > 0 && (
        <div className="property-grid">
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
                onChange={(value) => onParam(name, value)}
              />
            )
          })}
        </div>
      )}

      {extras.length > 0 && (
        <div className="property-advanced">
          <h3>其他参数</h3>
          <p className="subtle">这些字段不在组件定义中，会按当前值原样保留。</p>
          <div className="property-grid">
            {extras.map(([name, value]) => (
              <FieldEditor key={name} label={name} value={value} onChange={(next) => onParam(name, next)} />
            ))}
          </div>
        </div>
      )}

      {!schemaLoading && !schemaError && visibleParams.length === 0 && extras.length === 0 && (
        <p className="subtle">{type ? "该组件没有可发现的参数定义。" : "请选择组件类型。"}现有字段会保留。</p>
      )}
      {referenceCount > 0 && (
        <p className="property-help">当前名称被 {referenceCount} 处 @引用 使用，改名会自动同步引用。</p>
      )}

      <div className="property-actions">
        {pendingDelete ? (
          <div className="notice error" role="alert">
            删除后会有 {referenceCount} 个 @引用 失效。
            <Button size="small" onClick={onRemove}>
              仍然删除
            </Button>
            <Button size="small" onClick={() => setPendingDelete(false)}>
              取消
            </Button>
          </div>
        ) : (
          <Button variant="danger" leadingVisual={TrashIcon} onClick={requestRemove}>
            {index === null ? "删除此配置域" : "删除此条目"}
          </Button>
        )}
      </div>
    </div>
  )
}

function componentChoices(components: Component[], scope: string): Component[] {
  return components
    .filter((component) => component.scope === scope)
    .sort((left, right) => left.type.localeCompare(right.type))
}

function orderScopes(scopes: string[]): string[] {
  return [...scopes].sort((left, right) => {
    const leftIndex = scopeOrder.indexOf(left)
    const rightIndex = scopeOrder.indexOf(right)
    return (leftIndex < 0 ? 99 : leftIndex) - (rightIndex < 0 ? 99 : rightIndex) || left.localeCompare(right)
  })
}

function taskType(config: Data): string {
  return isRecord(config.task) && typeof config.task.type === "string" ? config.task.type : ""
}

function defaultHint(parameter: ParameterSchema): string | undefined {
  if (parameter.has_default === false || !Object.hasOwn(parameter, "default")) return undefined
  const value = parameter.default
  if (value === null || typeof value === "object") return undefined
  return String(value)
}
