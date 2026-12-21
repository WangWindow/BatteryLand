import platform from "../../../deeplatform/schemas/deeplatform.catalog.json" with { type: "json" }
import type { Declaration, Registration, Registry } from "../../http/components"
import type { NetworkConfig } from "../../http/experiments"
import { deploymentTargets, exportSchema } from "../../http/models"
import { checkComponent, checkDocument, schemaFor } from "./schema"

/** Wire format shared by DeepPlatform's live catalog, static index and file inspection. */
export interface PlatformCatalog {
  schema_version: number
  sources?: Record<string, string>
  scopes: {
    scope: string
    types: {
      registered: string
      qualname: string
      filename?: string
      sha256?: string
      summary?: string
      methods?: string[]
      schema?: Declaration["schema"]
      capabilities?: string[]
      accepts_curve_mask?: boolean
      points_per_cycle?: number
      preprocessing?: string
      channels?: string[]
      head_parameters?: string[]
      metric_display?: Declaration["metricDisplay"]
      export_profiles?: Declaration["exportProfiles"]
      parameter_schema?: Record<string, unknown>
      experiment_kind?: string
      staged?: boolean
      requires?: string[]
      inherited?: boolean
      accepts_extra_params: boolean
      defaults: Record<string, unknown>
      params: {
        name: string
        annotation: string | null
        required: boolean
        configurable: boolean
        default_repr?: string | null
      }[]
    }[]
  }[]
}

export interface Definition extends Declaration {
  digest?: string
  filename?: string
}

export function platformDefinitions(catalog: PlatformCatalog): Definition[] {
  if (catalog.schema_version !== 1) throw new Error("此版本的 DeepPlatform 组件目录格式不受支持。")
  return catalog.scopes.flatMap(({ scope, types }) =>
    types.map(
      (item): Definition => ({
        scope: scope.toLowerCase(),
        type: item.registered,
        symbol: item.qualname,
        filename: item.filename,
        digest: item.sha256,
        summary: item.summary ?? "",
        methods: item.methods,
        schema: item.schema ?? schemaFor(scope, item.registered),
        capabilities: item.capabilities,
        acceptsCurveMask: item.accepts_curve_mask,
        pointsPerCycle: item.points_per_cycle,
        preprocessing: item.preprocessing,
        channels: item.channels,
        headParameters: item.head_parameters,
        metricDisplay: item.metric_display,
        exportProfiles: item.export_profiles,
        task:
          item.experiment_kind === "train" || item.experiment_kind === "evaluate" || item.experiment_kind === "transfer"
            ? { kind: item.experiment_kind, staged: !!item.staged, requires: item.requires ?? [] }
            : undefined,
        inherited: item.inherited,
        acceptsExtraParams: item.accepts_extra_params || item.inherited,
        parameters: item.params
          .filter((p) => p.configurable)
          .map(({ name, annotation, required, default_repr }) => ({
            name,
            required,
            constraint: item.parameter_schema?.[name] as Declaration["schema"],
            annotation: annotation ?? undefined,
            default: Object.hasOwn(item.defaults, name)
              ? JSON.stringify(item.defaults[name])
              : (default_repr ?? undefined),
          })),
      }),
    ),
  )
}

const snapshot = platformDefinitions(platform)

export function componentScopes(registry?: Registry) {
  return [...new Set((registry ?? snapshot).map((entry) => entry.scope))]
}

type Choice = Definition & { registration?: Registration }
export type Source = Record<string, unknown>
export const record = (value: unknown): value is Source => !!value && typeof value === "object" && !Array.isArray(value)
export type Warn = (path: string, message: string) => void

export function definitions(scope: string, registry?: Registry, includeInactive = false): Choice[] {
  if (!registry) return snapshot.filter((item) => item.scope === scope)
  return registry
    .filter((entry) => entry.scope === scope && (includeInactive || entry.state === "enabled"))
    .map((registration) => ({ ...registration, registration }))
}

export function definition(scope: string, name: unknown, registry?: Registry) {
  if (typeof name !== "string") return
  return definitions(scope, registry).find((entry) => entry.type.toLowerCase() === name.toLowerCase())
}

export function taskSpec(name: unknown, registry?: Registry) {
  return definition("task", name, registry)?.task
}

/** The ONNX model and its fixed-window data source only work in an evaluation task. */
export function onnxOnly(item?: Declaration) {
  return (item?.scope === "model" || item?.scope === "datafactory") && !!item.capabilities?.includes("onnx_evaluation")
}

/** A declared channel order is part of the model input, even when the counts agree. */
export function channelMismatch(model: Declaration, factory: Declaration) {
  const expected = model.channels
  const channels = factory.channels
  if (expected && channels && (expected.length !== channels.length || expected.some((name, i) => name !== channels[i])))
    return `${model.type} 需要 ${expected.join("、")} 通道，当前为 ${channels.join("、")}。`
}

/** The local Flower task calls the same model for all clients and for validation. */
export function federationIssue(item: Declaration) {
  if (onnxOnly(item)) return "ONNX 仅用于普通评估实验。"
  if (item.scope === "model" && item.acceptsCurveMask === false)
    return `${item.type} 的 forward 无法接收曲线和掩码两个位置参数。`
  if (item.scope === "datafactory" && !item.capabilities?.includes("federated")) return "请选择支持联邦模拟的数据工厂。"
  if (item.scope === "validate" && !item.capabilities?.includes("federated")) return "请选择支持联邦模拟的验证组件。"
  if (item.scope === "task" && item.task?.kind !== "train") return "联邦模拟的本地任务应使用训练任务。"
}

export function defaultTask(kind: NonNullable<Declaration["task"]>["kind"]) {
  const item = definitions("task").find((entry) => entry.task?.kind === kind && !entry.task.staged)
  if (!item) throw new Error(`DeepPlatform 未提供 ${kind} 任务。`)
  return item.type
}

/** Feature extraction runs in a separate worker, without user-uploaded source modules. */
export function embeddingModels(registry?: Registry) {
  return definitions("model", registry)
    .filter((item) => item.registration?.origin !== "uploaded" && item.capabilities?.includes("cycle_embedding"))
    .map((item) => item.type)
}

export function transferSupport(config: Pick<NetworkConfig, "model" | "platform">, registry?: Registry) {
  const model = definition("model", config.model, registry)
  return {
    head: config.platform?.headParameters ?? model?.headParameters,
    shortWindow: config.platform?.shortWindow ?? !!model?.capabilities?.includes("short_window"),
  }
}

export function supportsEmbedding(
  config: Pick<NetworkConfig, "platform" | "model" | "extensions">,
  registry?: Registry,
) {
  return (
    !config.extensions?.model && hasCurveInputs(config, registry) && embeddingModels(registry).includes(config.model)
  )
}

function exporter(registry?: Registry) {
  return definitions("task", registry).find((item) => item.registration?.origin !== "uploaded" && item.exportProfiles)
}

/** The data factory and the installed exporter must agree on a signal layout. */
export function hasExportInputs(config: Pick<NetworkConfig, "platform">, registry?: Registry) {
  const factory = config.platform?.factory
  const installed = factory && definition("datafactory", factory.type, registry)
  if (factory?.preprocessing && factory.preprocessing !== installed?.preprocessing) return false
  const capabilities = factory ? installed?.capabilities : ["viq"]
  return !!exporter(registry)?.capabilities?.some((layout) => capabilities?.includes(layout))
}

/** Only offer conversions the installed exporter and the deployment kits both support. */
export function exportProfiles(registry?: Registry) {
  const provider = exporter(registry)
  return exportSchema.properties.precision.enum.flatMap((precision) => {
    const targets = deploymentTargets.filter((target) => provider?.exportProfiles?.[precision]?.includes(target))
    return targets.length ? [{ precision, targets, exporterDigest: provider?.digest }] : []
  })
}

/** Retain the factory contract for uploaded components. Older runs use the installed declaration. */
export function needsFullWindow(config: { platform?: { factory: { type: string; capabilities?: string[] } } }) {
  const factory = config.platform?.factory
  const flags = factory?.capabilities ?? (factory && definition("datafactory", factory.type)?.capabilities)
  return !!flags?.includes("complete_window")
}

/** Older BatteryLife runs used only the standard voltage, current and capacity layout. */
export function hasCurveInputs(config: { platform?: { factory: { type: string } } }, registry?: Registry) {
  const factory = config.platform?.factory
  return !factory || !!definition("datafactory", factory.type, registry)?.capabilities?.includes("viq")
}

interface Spec {
  definition?: Choice
  registration?: Registration
  type: string
  name: string
  path: string
  params: Source
}

/** Keep the component naming and reference rules used by DeepPlatform. No Python imports during editing. */
export function readComponents(raw: Source, mate: Source, problem: Warn, registry?: Registry) {
  const byName = new Map<string, Spec>()
  const entries = new Map<string, Spec[]>()
  const scopes = componentScopes(registry)
  checkDocument(raw, scopes, problem)
  for (const [root, items] of Object.entries(raw)) {
    if (root === "mate") continue
    const scope = root.toLowerCase()
    if (!scopes.includes(scope)) {
      problem(root, `未登记的组件域 ${root}。请选择 ${scopes.join("、")}。`)
      continue
    }
    if (entries.has(scope)) problem(root, "组件域重复，名称不区分大小写。")
    const multiple = Array.isArray(items)
    const group = multiple ? items : [items]
    if (scope === "task" && multiple) continue
    const choices = definitions(scope, registry, true)
    const list: Spec[] = []
    entries.set(scope, list)
    for (const [i, item] of group.entries()) {
      const path = multiple ? `${root}.${i}` : root
      if (!record(item) || typeof item.type !== "string") {
        problem(path, `${scope} 需要 type，可选填 params。`)
        continue
      }
      const type = item.type
      const spec = choices.find((c) => c.type.toLowerCase() === type.toLowerCase())
      if (!spec)
        problem(
          `${path}.type`,
          `${scope} 不支持 ${type}。可选 ${choices
            .filter((c) => c.registration?.state === "enabled" || !c.registration)
            .map((c) => c.type)
            .join("、")}。`,
        )
      const registration = spec?.registration
      if (registration && registration.state !== "enabled")
        problem(
          `${path}.type`,
          `${type} 已${registration.state === "deleted" ? "删除" : "禁用"}，请到组件库恢复或选择其他组件。`,
        )
      if (spec?.capabilities?.includes("deployment_only"))
        problem(`${path}.type`, `${type} 仅用于部署，评估请选择训练权重。`)
      else if (spec) checkComponent(item, spec, path, mate, problem)
      const name = item.name ?? (multiple ? type : root)
      if (typeof name !== "string" || !name.trim()) continue
      if (scope !== "task" && (byName.has(name) || Object.hasOwn(mate, name)))
        problem(`${path}.name`, `组件名 ${name} 与已有组件或 mate 变量重复。`)
      const params = record(item.params) ? item.params : {}
      const value = { definition: spec, type: spec?.type ?? type, name, params, path, registration }
      list.push(value)
      byName.set(name, value)
    }
  }

  const task = entries.get("task")?.[0]
  for (const name of task?.definition?.task?.requires ?? []) {
    if (!byName.has(name)) problem("task.type", `${task?.type} 需要名为 ${name} 的组件。`)
  }
  const resolving = new Set<string>()
  const ordered = new Set<string>()
  function check(spec: Spec) {
    if (ordered.has(spec.name)) return
    resolving.add(spec.name)
    function visit(value: unknown, path: string) {
      if (typeof value === "string" && value.length > 1 && value.startsWith("@")) {
        const name = value.slice(1)
        if (Object.hasOwn(mate, name) || name === "__experiment_path__" || name === "task") return
        const next = byName.get(name)
        if (!next) problem(path, `引用 ${value} 未定义，请检查 mate 或组件 name。`)
        else if (resolving.has(name)) problem(path, `组件引用成环，无法使用 ${value}。`)
        else check(next)
      } else if (Array.isArray(value) || record(value)) {
        for (const [k, v] of Object.entries(value)) visit(v, `${path}.${k}`)
      }
    }
    visit(spec.params, `${spec.path}.params`)
    resolving.delete(spec.name)
    ordered.add(spec.name)
  }
  for (const spec of byName.values()) check(spec)
  return {
    entries,
    primary: (scope: string, required = false, name = scope) => {
      const group = entries.get(scope)
      const item = group?.find((entry) => entry.name === name) ?? group?.[0]
      if (required && !item) problem(scope, `缺少 ${scope}。`)
      return item
    },
    /** 列表形式的组件域按 name 查找，例如 LPFT 的 optimizer_FT。 */
    named: (scope: string, name: string) => entries.get(scope)?.find((item) => item.name === name),
    metrics: entries.get("metric") ?? [],
  }
}
