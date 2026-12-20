import { isMap, isScalar, isSeq, parseDocument } from "yaml"
import { parseConfig } from "../../../contracts/compute/config"
import type { Experiment, ExperimentConfig, Partition } from "../../../contracts/http/experiments"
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
function upgrade(text: string, parts: Partition[]): string | undefined {
  const doc = parseDocument(text)
  const old = doc.getIn(["batteryland"])
  if (doc.errors.length || !isMap(doc.contents) || !isMap(old) || doc.hasIn(["batteryland", "clients"])) return
  const value = (key: string) => {
    const node = old.get(key)
    return isScalar(node) ? node.value : undefined
  }
  const split = old.get("split")
  const id = isMap(split) ? split.get("id") : undefined
  const part = parts.find((p) => p.id === id)
  if (part) doc.setIn(["datafactory", "params", "dataset"], part.binding)
  const name = value("name")
  if (typeof name === "string" && !doc.hasIn(["mate", "experiment"])) doc.setIn(["mate", "experiment"], name)
  const role = value("evaluation_role")
  if (role === "validation") doc.setIn(["mate", "evaluation_role"], role)
  const onnx = old.get("onnx")
  const weights = old.get("weights")
  if (isMap(onnx)) doc.setIn(["mate", "pretrain_path"], `models/${onnx.get("id")}`)
  else if (isMap(weights)) {
    const run = value("checkpoint")
    const file = weights.get("file")
    if (typeof run === "string" && typeof file === "string") doc.setIn(["mate", "pretrain_path"], `runs/${run}/${file}`)
  }
  const transfer = old.get("transfer")
  if (isMap(transfer)) {
    const strategies = transfer.get("strategies")
    const list = isSeq(strategies)
      ? strategies.items.flatMap((item) => (isScalar(item) && typeof item.value === "string" ? [item.value] : []))
      : []
    if (list.includes("staged")) return
    const options: Record<string, unknown> = {}
    for (const key of ["target_train_sizes", "seed_repeats"]) {
      const item = transfer.get(key)
      if (item !== undefined) options[key] = item
    }
    doc.setIn(["mate", "transfer"], doc.createNode(options))
    doc.setIn(["optimizers", "params", "used_parameters"], list.includes("head") ? ["head_output"] : "ALL")
  }
  if (doc.getIn(["loss", "type"]) === "mae") doc.setIn(["loss", "type"], "l1")
  if (doc.getIn(["optimizers", "type"]) === "adamWBuilder") {
    doc.setIn(["optimizers", "type"], "adamBuilder")
    if (!doc.hasIn(["optimizers", "params", "weight_decay"])) doc.setIn(["optimizers", "params", "weight_decay"], 0.01)
  }
  doc.deleteIn(["batteryland"])
  return doc.toString({ lineWidth: 0 })
}

/** Open an older snapshot as an editable document. History and on-disk YAML change only on explicit save. */
export function documentFor(item: Local, parts: Partition[], rename = false): Local {
  const parsed = parseConfig(item.yaml)
  const c = parsed.config
  if (c && parsed.legacy) {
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
  if (!parsed.legacy) {
    const yaml = upgrade(item.yaml, parts)
    if (yaml) return { ...item, yaml, converted: item.saved?.yaml === item.yaml ? yaml : undefined }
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
      : [["datafactory.params.dataset", part.binding]],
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

export function changeConfig(yaml: string, patch: Partial<ExperimentConfig>) {
  return updateYaml(yaml, (doc) => {
    if (doc.has("schema_version")) return Object.entries(patch)
    const changes: Change[] = []
    if ("source_run_id" in patch && patch.source_run_id && patch.source_checkpoint)
      changes.push(["mate.pretrain_path", `runs/${patch.source_run_id}/${patch.source_checkpoint}`])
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
