import { isScalar, parseDocument, stringify } from "yaml"
import { baseline, componentYaml, type SplitBinding } from "../../../contracts/compute/components/templates"
import { parseConfig } from "../../../contracts/compute/config"
import type { Experiment, ExperimentConfig, Partition } from "../../../contracts/http/experiments"
import type { ExperimentStart } from "./queries"

export interface Local {
  name: string
  yaml: string
  saved?: Experiment
  converted?: string
}

export function createFrom(start: ExperimentStart, parts: Partition[]): Local {
  const name = start.name.slice(0, 80)
  if (start.yaml) return documentFor({ name, yaml: start.yaml }, parts, true)
  const part = parts.find((p) => p.id === start.split && p.versionId === start.version) ?? {
    versionId: "",
    id: "",
    split: 0,
    dataset: "",
  }
  return { name, yaml: componentYaml(baseline(part), name, part) }
}

type Change = [string, unknown]

/** Replace scalars in-place to keep comments and blank lines, even inside a flow mapping. */
function updateYaml(yaml: string, change: (doc: ReturnType<typeof parseDocument>) => Change[]) {
  const doc = parseDocument(yaml)
  if (doc.errors.length) throw new Error("请先修复 YAML 语法，再使用快捷操作。")
  const changes = change(doc)
  const edits: { start: number; end: number; text: string }[] = []
  for (const [path, value] of changes) {
    const node = doc.getIn(path.split("."), true)
    if (isScalar(node) && node.range && !Array.isArray(value)) {
      edits.push({ start: node.range[0], end: node.range[1], text: stringify(value, { lineWidth: 0 }).trimEnd() })
    }
  }
  if (edits.length === changes.length) {
    let next = yaml
    for (const edit of edits.sort((a, b) => b.start - a.start))
      next = next.slice(0, edit.start) + edit.text + next.slice(edit.end)
    return next
  }
  for (const [path, value] of changes) doc.setIn(path.split("."), doc.createNode(value))
  return doc.toString({ lineWidth: 0 })
}

/** Changing a type must never drop user parameters, comments, or nearby sections. */
export function chooseType(yaml: string, path: string, type: string) {
  return updateYaml(yaml, (doc) => {
    if (!path.endsWith(".type") || !isScalar(doc.getIn(path.split("."), true)))
      throw new Error("请先在此组件内填写 type。")
    return [[path, type]]
  })
}

export function renameDocument(yaml: string, name: string) {
  return updateYaml(yaml, (doc) => {
    if (doc.has("schema_version")) return []
    const changes: Change[] = [["batteryland.name", name]]
    if (doc.getIn(["mate", "experiment"]) === doc.getIn(["batteryland", "name"]))
      changes.push(["mate.experiment", name])
    return changes
  })
}

/** Open a legacy snapshot as an editable projection. History and on-disk YAML change only on explicit save. */
export function documentFor(item: Local, parts: Partition[], rename = false): Local {
  const parsed = parseConfig(item.yaml)
  const c = parsed.config
  if (c && parsed.legacy) {
    const p = parts.find((p) => p.id === c.split_id)
    const binding = p ?? {
      id: c.split_id,
      versionId: c.dataset_version_id,
      split: item.saved?.split ?? 0,
      dataset: item.saved?.dataset ?? "",
    }
    const yaml = componentYaml(c, item.name, binding, parts)
    return { ...item, yaml, converted: item.saved?.yaml === item.yaml ? yaml : undefined }
  }
  if (parsed.legacy || item.saved) return item
  if (parsed.name && !rename) return { ...item, name: parsed.name }
  try {
    return { ...item, yaml: renameDocument(item.yaml, item.name) }
  } catch {
    return item
  }
}

export function bindSplit(yaml: string, part: SplitBinding) {
  return updateYaml(yaml, (doc) => {
    if (doc.has("schema_version"))
      return [
        ["dataset_version_id", part.versionId],
        ["split_id", part.id],
      ]
    const changes: Change[] = [
      ["batteryland.split.id", part.id],
      ["batteryland.split.version", part.split],
    ]
    if (doc.hasIn(["datafactory", "params", "dataset"])) changes.push(["datafactory.params.dataset", part.dataset])
    return changes
  })
}

export function changeConfig(yaml: string, patch: Partial<ExperimentConfig>, parts: Partition[]) {
  return updateYaml(yaml, (doc) => {
    if (doc.has("schema_version")) return Object.entries(patch)
    const changes: Change[] = []
    if ("additional_splits" in patch && patch.additional_splits) {
      const clients = [patch.split_id, ...patch.additional_splits].map((id, i) => ({
        id,
        version: parts.find((p) => p.id === id)?.split,
        ...("client_names" in patch && patch.client_names ? { name: patch.client_names[i] } : {}),
      }))
      changes.push(["batteryland.clients", clients], ["batteryland.federated.expected_clients", clients.length])
    }
    if (patch.early_cycles) {
      for (const scope of ["datafactory", "model"]) {
        if (scope === "model" && "source_cycles" in patch) continue
        const path = [scope, "params", "early_cycle_threshold"]
        const entry = doc.getIn(path)
        const key = typeof entry === "string" && entry.startsWith("@") ? `mate.${entry.slice(1)}` : path.join(".")
        if (!changes.some(([field]) => field === key)) changes.push([key, patch.early_cycles])
      }
      if ("source_cycles" in patch) changes.push(["model.params.early_cycle_threshold", patch.source_cycles])
    }
    return changes
  })
}
