import { components, definitions, type Scope, scopeLabels, taskTypes } from "../../contracts/compute/components/catalog"
import type { Registry } from "../../contracts/http/components"
import { type Devices, gpuName } from "../../contracts/http/devices"
import {
  type ModelName,
  modelCatalog,
  type NumericKey,
  numberFields,
  type Partition,
} from "../../contracts/http/experiments"
import { describeField, fieldKey, fieldsIn, normalizePath, type Token } from "./fields"
import { monaco } from "./monaco"

export interface Hints {
  registry?: Registry
  partitions: Partition[]
  devices?: Devices
}
export type EditorTarget = { line: number; column: number } | { field: string; suggest?: boolean }
const scalar = (token: Token) => new monaco.Range(token.line, token.start, token.line, token.end)

export function locate(editor: monaco.editor.IStandaloneCodeEditor, target: EditorTarget) {
  const model = editor.getModel()
  if (!model) return
  const point = "field" in target ? fieldsIn(model.getValue()).entries.get(target.field) : target
  if (!point) return
  const position = model.validatePosition({
    lineNumber: point.line,
    column: "start" in point ? point.start : point.column,
  })
  editor.setPosition(position)
  editor.revealPositionInCenterIfOutsideViewport(position)
  editor.focus()
  if ("suggest" in target && target.suggest) editor.trigger("batteryland", "editor.action.triggerSuggest", {})
}

type Fields = ReturnType<typeof fieldsIn>
/** The platform keys of a component, or the workbench's own keys under mate. */
function keysFor(parent: string, fields: Fields, registry?: Registry) {
  const path = normalizePath(parent)
  if (!path) return Object.keys(scopeLabels)
  if (path === "mate")
    return ["seed", "device", "experiment", "epochs", "lr", "pretrain_path", "transfer", "evaluation_role"]
  if (path === "mate.transfer") return ["target_train_sizes", "seed_repeats"]
  const root = path.split(".")[0] as Scope
  if (!Object.hasOwn(components, root)) return []
  if (root === path) return root === "task" ? ["type", "params"] : ["type", "name", "params"]
  const type = fields.entries.get(parent.replace(/\.params$/, ".type"))?.value
  const component = definitions(root, registry).find((c) => c.type.toLowerCase() === type?.toLowerCase())
  if (path === `${root}.params`) return (component?.params as string[]) ?? []
  if (path === "validate.params.used_metric")
    return Array.from(fields.entries.values())
      .filter((t) => t.path.startsWith("metric.") && t.key === "type")
      .map((t) => fields.entries.get(t.path.replace(/\.type$/, ".name"))?.value ?? t.value)
  return []
}

function propertyItems(line: string, position: monaco.Position, fields: Fields, registry?: Registry, token?: Token) {
  const { lineNumber, column } = position
  const prefix = line.slice(0, column - 1)
  const match = /^( *(?:- +)?)[\w-]*$/.exec(prefix)
  if (!match) return []
  const indent = match[1]?.length ?? 0
  let parent = token?.path.split(".").slice(0, -1).join(".") ?? ""
  if (!token && indent) {
    for (let n = lineNumber - 1; n > 0; n--) {
      const previous = fields.byLine.get(n)
      if (previous && previous.indent < indent) {
        parent = previous.path
        break
      }
      if (previous && previous.indent === indent && !match[1]?.includes("-")) {
        parent = previous.path.split(".").slice(0, -1).join(".")
        break
      }
    }
  }
  const keys = keysFor(parent, fields, registry)
  const end = indent + (token?.key.length ?? line.slice(indent).match(/^[\w-]*/)?.[0].length ?? 0) + 1
  return keys.flatMap((key) => {
    const path = parent ? `${parent}.${key}` : key
    if (fields.entries.has(path) && token?.key !== key && !match[1]?.includes("-")) return []
    const help = describeField(path, registry)
    // Constructor defaults come from the platform catalog; other keys are filled in by the user.
    const owner = /^(\w+)\.params\.(\w+)$/.exec(path)
    const selected = owner ? fields.entries.get(`${owner[1]}.type`)?.value : undefined
    const component =
      owner && selected
        ? definitions(owner[1] as Scope, registry).find((c) => c.type.toLowerCase() === selected.toLowerCase())
        : undefined
    const value = owner ? (component?.defaults[owner[2] ?? ""] ?? "") : ""
    const scope = Object.hasOwn(components, key) ? definitions(key as Scope, registry) : undefined
    const insert = token ? key : !parent && scope ? `${key}:\n  type: ${scope[0]?.type ?? ""}` : `${key}: ${value}`
    return [
      {
        label: key,
        kind: monaco.languages.CompletionItemKind.Property,
        detail: help.label,
        documentation: help.description,
        insertText: insert,
        range: new monaco.Range(lineNumber, indent + 1, lineNumber, end),
      },
    ]
  })
}

function completions(model: monaco.editor.ITextModel, position: monaco.Position, hints: Hints) {
  const { lineNumber, column } = position
  const fields = fieldsIn(model.getValue())
  const { entries } = fields
  const line = model.getLineContent(lineNumber)
  if (line.slice(0, column - 1).includes("#")) return []
  const token = fields.byLine.get(lineNumber)
  if (!token || column <= token.indent + token.key.length + 1)
    return propertyItems(line, position, fields, hints.registry, token)
  if (column > token.end) return []
  const kind = monaco.languages.CompletionItemKind
  const suggestions: monaco.languages.CompletionItem[] = []
  const range = scalar(token)
  function add(value: string, detail: string, edits?: monaco.editor.ISingleEditOperation[]) {
    suggestions.push({
      label: edits ? detail : value,
      filterText: edits ? `${value} ${detail}` : value,
      kind: edits ? kind.Reference : kind.Value,
      insertText: value,
      detail: edits ? value : detail,
      range,
      additionalTextEdits: edits,
    })
  }
  const { path, key } = token
  const scope = path.split(".")[0] as Scope
  if (key === "type" && Object.hasOwn(components, scope)) {
    for (const entry of definitions(scope, hints.registry)) {
      const detail =
        scope === "task"
          ? taskTypes[entry.type as keyof typeof taskTypes]
          : scope === "model"
            ? modelCatalog[entry.type as ModelName]?.description
            : entry.params.join(", ")
      add(entry.type, entry.registration?.summary || detail || scopeLabels[scope])
    }
  } else if (path === "datafactory.params.dataset") {
    for (const p of hints.partitions)
      add(
        p.binding,
        `${p.dataset} · D${p.version} / S${p.split} ${p.splitName} · 训练 ${p.counts.train} 验证 ${p.counts.validation} 测试 ${p.counts.test}`,
      )
  } else if (path === "mate.device") {
    if (entries.get("model.type")?.value === "ONNX") add("cpu", "ONNX · CPU")
    else {
      add("cuda:0", "由工作台分配一张 NVIDIA 显卡")
      for (const gpu of hints.devices?.gpus ?? [])
        if (gpu.index) add(`cuda:${gpu.index}`, `${gpuName(gpu)} · 指定这张显卡`)
      add("cpu", "由 deeplatform 在 CPU 上执行，不占用显卡")
    }
  } else if (path === "mate.evaluation_role") {
    add("validation", "验证组")
    add("test", "测试组")
  } else if (key === "used_parameters") {
    add("ALL", "训练全部参数")
    add("[head_output]", "只训练预测头 · BatteryLifeFinetune")
  } else if (key === "monitor") for (const value of ["mae", "mape", "rmse"]) add(value, "验证集指标")
  else {
    const field = fieldKey(path) as NumericKey
    if (Object.hasOwn(numberFields, field)) add(String(numberFields[field].initial), numberFields[field].label)
  }
  if (path.includes(".params.")) {
    const modelParameter = scope === "optimizers" && key === "model"
    for (const item of entries.values()) {
      // experiment、device 等不适合作为数值参数的引用
      if (
        !modelParameter &&
        item.path.startsWith("mate.") &&
        !/\.(experiment|device|pretrain_path|evaluation_role)$/.test(item.path)
      )
        add(JSON.stringify(`@${item.key}`), `${item.path} = ${item.value}`)
      if (
        item.key === "type" &&
        ((modelParameter && item.path === "model.type") || (scope === "validate" && item.path.startsWith("metric.")))
      ) {
        const ref =
          entries.get(item.path.replace(/\.type$/, ".name"))?.value ??
          (item.path === "model.type" ? "model" : item.value)
        add(JSON.stringify(`@${ref}`), `${item.path} · ${item.value}`)
      }
    }
  }
  return suggestions
}

export function registerHints(model: monaco.editor.ITextModel, get: () => Hints | undefined) {
  const hover = monaco.languages.registerHoverProvider("yaml", {
    provideHover(current, position) {
      if (model !== current) return
      const token = fieldsIn(current.getValue()).byLine.get(position.lineNumber)
      if (!token) return
      const { label, description, range } = describeField(token.path, get()?.registry)
      return { contents: [{ value: `**${label}**  \n${description}  \n${range}` }] }
    },
  })
  const completion = monaco.languages.registerCompletionItemProvider("yaml", {
    triggerCharacters: [" ", "@"],
    provideCompletionItems(current, position) {
      const hints = get()
      return { suggestions: hints && current === model ? completions(current, position, hints) : [] }
    },
  })
  return () => {
    hover.dispose()
    completion.dispose()
  }
}
