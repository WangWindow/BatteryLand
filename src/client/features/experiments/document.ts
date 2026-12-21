import { isMap, isScalar, isSeq, parseDocument } from "yaml"
import { definition } from "../../../contracts/compute/components/catalog"
import { parseConfig } from "../../../contracts/compute/config"
import { checkpointPath, componentPath } from "../../../contracts/compute/references"
import type { Registry } from "../../../contracts/http/components"
import type { Experiment, ExperimentConfig, Partition } from "../../../contracts/http/experiments"
import { checkpointName } from "../../../contracts/http/models"
import type { ExperimentStart } from "./queries"
import { type Change, experimentYaml, updateYaml, yamlFor } from "./yaml"

export interface Local {
  name: string
  yaml: string
  saved?: Experiment
  taskId?: string
  converted?: string
}

const unbound = { versionId: "", id: "", split: 0, dataset: "", binding: "" }

export function createFrom(start: ExperimentStart, parts: Partition[]): Local {
  const name = start.name.slice(0, 80)
  if (start.yaml !== undefined) return documentFor({ name, yaml: start.yaml }, parts, true)
  const part = "split" in start ? parts.find((p) => p.id === start.split && p.versionId === start.version) : undefined
  return { name, yaml: experimentYaml("train", name, part ?? unbound) }
}

/** Changing a type must never drop user parameters, comments, or nearby sections. */
export function chooseType(yaml: string, path: string, type: string) {
  return updateYaml(yaml, (doc) => {
    if (!path.endsWith(".type") || !isScalar(doc.getIn(path.split("."), true)))
      throw new Error("请先在此组件内填写 type。")
    const changes: Change[] = [[path, type]]
    return changes
  })
}

export function renameDocument(yaml: string, name: string) {
  return updateYaml(yaml, () => [["mate.experiment", name]])
}

/**
 * 接入平台配置之前的草稿把划分和已有权重写在 batteryland 段。这里按位置改写：
 * 划分改为 datafactory.params.dataset 中的名称，已有权重改为 mate.pretrain_path。
 * 联邦模拟和分阶段微调在平台配置里另有写法，保持原文并提示重新创建。
 */
function upgrade(item: Local, parts: Partition[], rename: boolean): Local | undefined {
  const doc = parseDocument(item.yaml)
  const old = doc.getIn(["batteryland"])
  if (doc.errors.length || !isMap(doc.contents) || !isMap(old) || doc.hasIn(["batteryland", "clients"])) return
  if (old.has("onnx")) return
  const split = old.get("split")
  const id = isMap(split) ? split.get("id") : undefined
  const part = parts.find((p) => p.id === id)
  if (old.has("split") && !part) return
  if (part) doc.setIn([...componentPath(doc, "datafactory"), "params", "dataset"], part.binding)
  const original = old.get("name") ?? doc.getIn(["mate", "experiment"])
  const name = !rename && !item.saved && typeof original === "string" && original.trim() ? original : item.name
  doc.setIn(["mate", "experiment"], name)
  const role = old.get("evaluation_role")
  if (role !== undefined) doc.setIn(["mate", "evaluation_role"], role)
  const weights = old.get("weights")
  if (weights || old.has("checkpoint")) {
    const run = old.get("checkpoint")
    if (typeof run !== "string" || !isMap(weights) || weights.get("file") !== checkpointName) return
    doc.setIn(["mate", "pretrain_path"], checkpointPath(run))
  }
  const optimizer = componentPath(doc, "optimizers", "optimizer")
  const transfer = old.get("transfer")
  if (isMap(transfer)) {
    const strategies = transfer.get("strategies")
    if (!isSeq(strategies) || strategies.items.length !== 1) return
    const strategy = strategies.get(0)
    if (strategy !== "head" && strategy !== "full") return
    const options: Record<string, unknown> = {}
    for (const key of ["target_train_sizes", "seed_repeats"]) {
      const item = transfer.get(key)
      if (item !== undefined) options[key] = item
    }
    doc.setIn(["mate", "transfer"], doc.createNode(options))
    const selection =
      strategy === "head"
        ? definition("model", doc.getIn([...componentPath(doc, "model"), "type"]))?.headParameters
        : "ALL"
    if (!selection) return
    doc.setIn([...optimizer, "params", "used_parameters"], selection)
  }
  if (doc.getIn([...componentPath(doc, "loss"), "type"]) === "mae")
    doc.setIn([...componentPath(doc, "loss"), "type"], "l1")
  doc.deleteIn(["batteryland"])
  const yaml = doc.toString({ lineWidth: 0 })
  return { ...item, name, yaml, converted: item.saved?.yaml === item.yaml ? yaml : undefined }
}

/** Open an older snapshot as an editable document. History and on-disk YAML change only on explicit save. */
export function documentFor(item: Local, parts: Partition[], rename = false): Local {
  const parsed = parseConfig(item.yaml)
  const c = parsed.config
  if (c && parsed.legacy && !("model_asset_id" in c)) {
    const p = parts.find((part) => part.id === c.split_id) ?? {
      ...unbound,
      id: c.split_id,
      versionId: c.dataset_version_id,
      split: item.saved?.split ?? 0,
      dataset: item.saved?.dataset ?? "",
    }
    const yaml = yamlFor(c, p, item.name)
    return { ...item, yaml, converted: item.saved?.yaml === item.yaml ? yaml : undefined }
  }
  if (parsed.legacyEnvelope) {
    try {
      return upgrade(item, parts, rename) ?? item
    } catch {
      // A malformed legacy mapping must still open as editable text.
      return item
    }
  }
  if (parsed.legacy || item.saved) return item
  if (parsed.name && !rename) return { ...item, name: parsed.name }
  try {
    return { ...item, yaml: renameDocument(item.yaml, item.name) }
  } catch {
    return item
  }
}

export function bindSplit(yaml: string, part: Partition) {
  return updateYaml(yaml, (doc) =>
    doc.has("schema_version")
      ? [
          ["dataset_version_id", part.versionId],
          ["split_id", part.id],
        ]
      : [[`${componentPath(doc, "datafactory").join(".")}.params.dataset`, part.binding]],
  )
}

/** Drop only the explicit budget. The next edit to the observation window should also take effect. */
export function removeTrainingLimit(yaml: string) {
  const doc = parseDocument(yaml)
  if (doc.errors.length) throw new Error("请先修复 YAML 语法。")
  if (doc.has("schema_version")) doc.delete("target_train_sizes")
  else {
    const options = doc.getIn(["mate", "transfer"])
    if (!isMap(options)) throw new Error("未找到目标域样本量设置。")
    options.delete("target_train_sizes")
    if (options.get("seed_repeats") === 1) options.delete("seed_repeats")
    if (!options.items.length) doc.deleteIn(["mate", "transfer"])
  }
  return doc.toString({ lineWidth: 0 })
}

export function changeConfig(yaml: string, patch: Partial<ExperimentConfig>, registry?: Registry) {
  return updateYaml(yaml, (doc) => {
    if (doc.has("schema_version")) return Object.entries(patch)
    const changes: Change[] = []
    if ("source_run_id" in patch && patch.source_run_id && patch.source_checkpoint)
      changes.push(["mate.pretrain_path", patch.pretrain_path ?? checkpointPath(patch.source_run_id)])
    if (patch.early_cycles) {
      const window = patch.early_cycles
      const factory = componentPath(doc, "datafactory")
      const threshold = "early_cycle_threshold"
      for (const scope of ["datafactory", "model"]) {
        const section = componentPath(doc, scope)
        const path = [...section, "params", threshold]
        const entry = doc.getIn(path)
        if (entry === undefined) {
          const type = doc.getIn([...section, "type"])
          if (!definition(scope, type, registry)?.parameters.some((p) => p.name === threshold)) continue
        }
        if (scope === "model" && "source_cycles" in patch) {
          if (patch.source_cycles) changes.push([path.join("."), patch.source_cycles])
          continue
        }
        const key = typeof entry === "string" && entry.startsWith("@") ? `mate.${entry.slice(1)}` : path.join(".")
        if (!changes.some(([field]) => field === key)) changes.push([key, window])
      }
      // Keep the source network intact and narrow only the target factory's mask bounds.
      for (const name of ["eval_cycle_min", "eval_cycle_max", "seq_len"]) {
        const path = [...factory, "params", name]
        const raw = doc.getIn(path)
        const value = typeof raw === "string" && raw.startsWith("@") ? doc.getIn(["mate", raw.slice(1)]) : raw
        if (typeof value === "number" && value > window) changes.push([path.join("."), window])
      }
    }
    return changes
  })
}
