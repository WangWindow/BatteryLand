import { AlertCircle, ChevronRight, Copy, Plus } from "lucide-react"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import type { Component } from "../../api/types"
import { Alert, AlertDescription } from "../../components/ui/alert"
import { Badge } from "../../components/ui/badge"
import { Button } from "../../components/ui/button"
import { NativeSelect, NativeSelectOption } from "../../components/ui/native-select"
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
  isRecord,
  listComponentEntries,
  nodeify,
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
} from "../../lib/config-document"
import { configTitles } from "../../lib/config-metadata"
import { enabledComponents, isEnabledComponent } from "../../lib/task-support"
import { cn } from "../../lib/utils"
import { referenceCandidates } from "./completion-items"
import { ComponentEditor } from "./component-form"
import { MatePanel } from "./mate-panel"

const scopeOrder = [
  "model",
  "mate",
  "optimizers",
  "schedulers",
  "loss",
  "metric",
  "hook",
  "runtime",
  "validate",
  "others",
]

/** Sections rendered inside the same outline, owned by the editor page. */
export type BindingSection = "meta" | "task" | "data"

/** Ask the outline to show a section (optionally focusing a bound control). */
export type RevealRequest = { section: string; target?: string; nonce: number }

type ConfigOutlineProps = {
  text: string
  components: Component[]
  devices: string[]
  devicesLoading?: boolean
  devicesError?: unknown
  onRefreshDevices?: () => void
  /** Dataset names offered in reference datalists. */
  datasetNames?: string[]
  sections: Record<BindingSection, ReactNode>
  revealRequest?: RevealRequest | null
  onChange: (text: string) => void
}

const outlineItem =
  "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none aria-[current=true]:bg-accent aria-[current=true]:font-medium aria-[current=true]:text-accent-foreground"

const bindingTitles: Record<BindingSection, string> = {
  meta: "基本信息",
  task: "任务",
  data: "数据",
}

/**
 * The whole experiment configuration as one outline: the platform bindings
 * (基本信息 / 任务 / 数据) share the nav with the YAML component scopes, so the
 * same thing can no longer be configured in two places.
 */
export function ConfigOutline({
  text,
  components,
  devices,
  devicesLoading = false,
  devicesError,
  onRefreshDevices,
  datasetNames = [],
  sections,
  revealRequest,
  onChange,
}: ConfigOutlineProps) {
  const parsed = useMemo(() => parseYamlDocument(text), [text])
  const config = parsed.value
  const documentScopes = useMemo(() => orderScopes(scopeNames(config)), [config])

  const [focus, setFocus] = useState<string>("meta")
  const [newScope, setNewScope] = useState("")
  const [focusRequest, setFocusRequest] = useState<string | null>(null)
  const outlineRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const allNames = useMemo(() => collectComponentNames(config), [config])
  const duplicateNames = useMemo(() => duplicateComponentNames(config), [config])
  const references = useMemo(() => collectReferences(config), [config])
  const referenceOptions = useMemo(() => referenceCandidates(config), [config])

  // The 运行设置 and 模型 sections are part of the fixed form; the datafactory
  // scope lives inside 数据, next to the dataset binding its `dataset`
  // parameter is derived from.
  const navScopes = useMemo(() => {
    const scopes = new Set(["mate", "model", ...documentScopes])
    scopes.delete("datafactory")
    return orderScopes([...scopes])
  }, [documentScopes])
  const availableScopes = useMemo(() => {
    const existing = new Set(documentScopes)
    return orderScopes(
      [...new Set(enabledComponents(components).map((item) => item.scope))].filter(
        (scope) =>
          scope !== "mate" &&
          scope !== "task" &&
          scope !== "datafactory" &&
          scope !== "model" &&
          !existing.has(scope),
      ),
    )
  }, [documentScopes, components])
  const scopeToAdd = newScope && availableScopes.includes(newScope) ? newScope : (availableScopes[0] ?? "")

  useEffect(() => {
    if (focus !== "meta" && focus !== "task" && focus !== "data" && !navScopes.includes(focus))
      setFocus("meta")
  }, [navScopes, focus])

  useEffect(() => {
    if (!focusRequest) return
    outlineRefs.current[focusRequest]?.focus()
    setFocusRequest(null)
  }, [focusRequest])

  useEffect(() => {
    if (!revealRequest) return
    setFocus(revealRequest.section)
    const frame = window.setTimeout(() => {
      if (revealRequest.target) {
        const node = document.querySelector<HTMLElement>(`[data-editor-target="${revealRequest.target}"]`)
        if (node) {
          node.scrollIntoView({ behavior: "smooth", block: "center" })
          const control = node.querySelector<HTMLElement>("select, input, button")
          control?.focus({ preventScroll: true })
          return
        }
      }
      outlineRefs.current[revealRequest.section]?.focus()
    }, 80)
    return () => window.clearTimeout(frame)
  }, [revealRequest])

  if (parsed.error && text.trim()) {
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
  }

  function addScope() {
    if (!scopeToAdd) return
    const type = componentChoices(components, scopeToAdd)[0]?.type
    if (!type) return
    apply((document) => document.setIn([scopeToAdd], nodeify(document, { type, params: {} })))
    setFocus(scopeToAdd)
  }

  const shared: Omit<SharedPaneProps, "scope"> = {
    config,
    components,
    allNames,
    duplicateNames,
    references,
    referenceOptions,
    datasetNames,
    apply,
  }

  return (
    <div className="grid overflow-hidden rounded-lg border border-border lg:grid-cols-[220px_minmax(0,1fr)]">
      <nav
        aria-label="配置条目"
        className="grid grid-cols-[repeat(2,minmax(0,1fr))] content-start gap-0.5 border-b border-border bg-muted/40 p-2 lg:flex lg:flex-col lg:border-r lg:border-b-0"
      >
        {(Object.keys(bindingTitles) as BindingSection[]).map((section) => (
          <button
            key={section}
            type="button"
            aria-current={focus === section ? true : undefined}
            ref={(node) => {
              outlineRefs.current[section] = node
            }}
            onClick={() => selectScope(section)}
            className={outlineItem}
          >
            {bindingTitles[section]}
          </button>
        ))}
        {navScopes.map((scope) => {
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
              <span className="min-w-0 truncate">{configTitles[scope] ?? scope}</span>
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
                    {configTitles[scope] ?? scope}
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

      {focus === "meta" ? (
        <section className="min-w-0 p-4" aria-label="基本信息">
          {sections.meta}
        </section>
      ) : focus === "task" ? (
        <section className="min-w-0 p-4" aria-label="任务配置">
          {sections.task}
        </section>
      ) : focus === "data" ? (
        <section className="flex min-w-0 flex-col gap-6 p-4" aria-label="数据配置">
          {sections.data}
          <div className="border-t border-border pt-4">
            <ScopePane key="datafactory" scope="datafactory" {...shared} />
          </div>
        </section>
      ) : focus === "mate" ? (
        <section className="min-w-0 p-4" aria-label="运行设置配置">
          <MatePanel
            value={isRecord(config.mate) ? config.mate : {}}
            devices={devices}
            devicesLoading={devicesLoading}
            devicesError={devicesError}
            onRefreshDevices={onRefreshDevices}
            onChange={(key, value) =>
              apply((document) => {
                if (value === undefined) document.deleteIn(["mate", key])
                else document.setIn(["mate", key], value)
              })
            }
            onExtrasChange={(extra) =>
              apply((document) => {
                const mate = isRecord(config.mate) ? config.mate : {}
                document.setIn(["mate"], nodeify(document, { ...mate, ...extra }))
              })
            }
          />
        </section>
      ) : (
        <section className="min-w-0 p-4" aria-label={`${configTitles[focus] ?? focus}配置`}>
          <ScopePane key={focus} scope={focus} {...shared} />
        </section>
      )}
    </div>
  )
}

type SharedPaneProps = {
  scope: string
  config: Data
  components: Component[]
  allNames: string[]
  duplicateNames: Set<string>
  references: Map<string, number>
  referenceOptions: string[]
  datasetNames: string[]
  apply: (mutator: (document: ConfigDocument) => void) => void
}

/** One component scope: heading, add controls and its entries. */
function ScopePane({
  scope,
  config,
  components,
  allNames,
  duplicateNames,
  references,
  referenceOptions,
  datasetNames,
  apply,
}: SharedPaneProps) {
  const title = configTitles[scope] ?? scope
  const shape = scopeShape(config, scope)
  const entries = listComponentEntries(config, scope)
  const choices = componentChoices(components, scope)
  const unresolved = useMemo(() => unresolvedReferences(config), [config])
  const [newType, setNewType] = useState("")
  const [expanded, setExpanded] = useState<string | null>(null)
  const selectedNewType =
    newType && choices.some((item) => item.type === newType) ? newType : (choices[0]?.type ?? "")

  function addEntry() {
    const type = selectedNewType
    if (!type) return
    const component: ConfigComponent = { type, name: uniqueComponentName(config, type), params: {} }
    const currentEntries = entries
    const currentShape = shape
    apply((document) => addComponent(document, scope, component))
    setExpanded(currentShape === "missing" ? null : `${scope}:${currentEntries.length}`)
  }

  function rename(index: number | null, previous: string, next: string) {
    apply((document) => {
      if (!next) {
        setComponentField(document, scope, index, "name", undefined)
        return
      }
      renameReferences(document, previous, next)
      setComponentField(document, scope, index, "name", next)
    })
  }

  function changeType(index: number | null, nextType: string, previous: string) {
    apply((document) => changeComponentType(document, scope, index, nextType, previous))
  }

  function duplicateEntry(entry: ComponentEntry) {
    const name = uniqueComponentName(config, `${entry.name}_copy`)
    apply((document) =>
      addComponent(document, scope, {
        ...entry.component,
        name,
        params: isRecord(entry.component.params) ? { ...entry.component.params } : {},
      }),
    )
    setExpanded(`${scope}:${entries.length}`)
  }

  function removeEntry(index: number | null) {
    apply((document) => removeComponent(document, scope, index))
    setExpanded(null)
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{title}</h2>
          {shape === "list" && entries.length > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">
              共 {entries.length} 个条目；组件名称用于 @引用，可单独修改。
            </p>
          )}
        </div>
        {choices.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              aria-label={`${title}组件类型`}
              className="w-44"
              value={selectedNewType}
              onChange={(event) => setNewType(event.target.value)}
            >
              {choices.map((item) => (
                <NativeSelectOption key={item.id} value={item.type}>
                  {item.type}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Button variant="outline" onClick={addEntry}>
              <Plus aria-hidden="true" />
              {shape === "object" ? "添加另一项" : "添加条目"}
            </Button>
          </div>
        )}
      </div>

      {shape === "missing" ? (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border px-4 py-8">
          <h3 className="text-sm font-semibold">尚未添加{title}</h3>
          {choices.length > 0 ? (
            <Button onClick={addEntry}>从组件库添加</Button>
          ) : (
            <p className="text-xs text-muted-foreground">该分类还没有启用的组件，可通过 YAML 编辑。</p>
          )}
        </div>
      ) : shape === "object" ? (
        <ComponentEditor
          key={`${scope}:object`}
          scope={scope}
          title={title}
          index={null}
          component={entries[0].component}
          components={components}
          names={allNames}
          duplicates={duplicateNames}
          references={references}
          referenceOptions={referenceOptions}
          datasetNames={datasetNames}
          onParam={(name, value) =>
            apply((document) => setLinkedComponentParam(document, scope, null, name, value))
          }
          onName={(next) => rename(null, entries[0].name, next)}
          onType={(next) => changeType(null, next, entries[0].name)}
          onRemove={() => removeEntry(null)}
        />
      ) : entries.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-8">
          <h3 className="text-sm font-semibold">添加{title}</h3>
          <p className="mt-1 text-xs text-muted-foreground">每条组件都会独立保存名称和参数。</p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {entries.map((entry) => {
            const isOpen = expanded === `${scope}:${entry.index}`
            const referenceCount = references.get(entry.name) ?? 0
            const duplicated = duplicateNames.has(entry.name)
            const paramCount = Object.keys(
              isRecord(entry.component.params) ? entry.component.params : {},
            ).length
            return (
              <div
                className="overflow-hidden rounded-lg border border-border"
                key={`${scope}:${entry.index}`}
              >
                <div className="flex items-center gap-2 p-1.5">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setExpanded(isOpen ? null : `${scope}:${entry.index}`)}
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
                    onClick={() => duplicateEntry(entry)}
                  >
                    <Copy aria-hidden="true" />
                    复制
                  </Button>
                </div>
                {isOpen && (
                  <div className="border-t border-border p-3">
                    <ComponentEditor
                      scope={scope}
                      title={title}
                      index={entry.index}
                      component={entry.component}
                      components={components}
                      names={allNames}
                      duplicates={duplicateNames}
                      references={references}
                      referenceOptions={referenceOptions}
                      datasetNames={datasetNames}
                      onParam={(name, value) =>
                        apply((document) =>
                          setLinkedComponentParam(document, scope, entry.index, name, value),
                        )
                      }
                      onName={(next) => rename(entry.index, entry.name, next)}
                      onType={(next) => changeType(entry.index, next, entry.name)}
                      onRemove={() => removeEntry(entry.index)}
                    />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {(duplicateNames.size > 0 || unresolved.length > 0) && (
        <div className="flex flex-col gap-2">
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
