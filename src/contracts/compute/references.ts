import { isMap, isScalar, isSeq, parseDocument, type Range, stringify } from "yaml"
import { yamlLimit } from "../http/experiments"
import { checkpointName, type DeploymentTarget } from "../http/models"

export type ResourceReference = {
  key: string
  label: string
} & (
  | { kind: "dataset" }
  | { kind: "checkpoint"; transferSource: boolean }
  | { kind: "onnx"; targets: DeploymentTarget[] }
)

/** Keep the human-readable and persisted forms of weight references in sync. */
export function checkpointPath(run: string, imported = false) {
  return `${imported ? "weights" : "runs"}/${run}/${checkpointName}`
}

export function onnxPath(asset: string) {
  return `models/${asset}`
}

export const referenceHint = `${checkpointPath("<实验名称>")} 或 ${checkpointPath("<权重名称>", true)}`
export const onnxHint = onnxPath("<ONNX 模型名称>")
const runId = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"
const checkpoint = new RegExp(`^(runs|weights)/(${runId})/${checkpointName}$`)
const graph = new RegExp(`^${onnxPath(`(${runId})`)}$`)

export function parseOnnxReference(value: unknown) {
  return typeof value === "string" ? graph.exec(value)?.[1] : undefined
}

export function parseReference(value: unknown) {
  if (typeof value !== "string") return
  const match = checkpoint.exec(value)
  if (match?.[2]) return { path: value, id: match[2], imported: match[1] === "weights", file: checkpointName } as const
}

/** Match the named instance consumed by the task, whether a scope is a mapping or a list. */
export function componentPath(
  doc: ReturnType<typeof parseDocument>,
  scope: string,
  name = scope,
): [string] | [string, number] {
  const key = isMap(doc.contents)
    ? doc.contents.items.find((pair) => isScalar(pair.key) && String(pair.key.value).toLowerCase() === scope)?.key
    : undefined
  const root = isScalar(key) ? String(key.value) : scope
  const group = doc.getIn([root], true)
  if (!isSeq(group)) return [root]
  const index = group.items.findIndex((entry) => isMap(entry) && (entry.get("name") ?? entry.get("type")) === name)
  return [root, Math.max(0, index)]
}

export interface ScalarEdit {
  range: Range
  value: unknown
}

/** Quoted strings also work in flow mappings and JSON. Block scalars consume their line break. */
export function applyScalarEdits(text: string, edits: ScalarEdit[]) {
  let out = text
  for (const {
    range: [start, end],
    value,
  } of edits.toSorted((a, b) => b.range[0] - a.range[0])) {
    const token = typeof value === "string" ? JSON.stringify(value) : stringify(value, { lineWidth: 0 }).trimEnd()
    const newline = text.slice(start, end).match(/\r?\n$/)?.[0] ?? ""
    out = out.slice(0, start) + token + newline + out.slice(end)
  }
  return out
}

/** 只替换平台定义的引用位置，保留注释、模型参数、字符串内容与缩进。 */
export function translateReferences(text: string, names: ReadonlyMap<string, string>) {
  if (!names.size || text.length > yamlLimit || (!text.includes("dataset") && !text.includes("pretrain_path")))
    return text
  const doc = parseDocument(text, { prettyErrors: false })
  if (doc.errors.length) return text
  const edits: ScalarEdit[] = []
  function replace(path: (string | number)[]) {
    const node = doc.getIn(path, true)
    if (!isScalar(node) || !node.range || typeof node.value !== "string" || node.anchor || node.tag) return
    const value = names.get(node.value)
    if (value && value !== node.value) edits.push({ range: node.range, value })
  }
  replace([...componentPath(doc, "datafactory"), "params", "dataset"])
  replace(["mate", "pretrain_path"])
  const clients = doc.getIn(["mate", "federation", "clients"])
  if (isSeq(clients))
    for (const index of clients.items.keys()) replace(["mate", "federation", "clients", index, "dataset"])
  return applyScalarEdits(text, edits)
}
