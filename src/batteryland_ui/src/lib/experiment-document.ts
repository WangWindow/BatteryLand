import type { Experiment } from "../api/types"
import { isRecord, nodeify, parseYamlDocument, serializeYaml } from "./config-document"

export type ExperimentSplitReference = {
  id: string
  version: number
}

export type ExperimentMetadata = {
  name: string
  split: ExperimentSplitReference | null
  federatedSplit: string
  checkpoint: string
}

export type ExperimentMetadataPatch = {
  name?: string
  split?: ExperimentSplitReference | null
  federatedSplit?: string | null
  checkpoint?: string | null
}

const emptyMetadata: ExperimentMetadata = {
  name: "",
  split: null,
  federatedSplit: "",
  checkpoint: "",
}

export function hasExperimentMetadata(value: unknown): boolean {
  return isRecord(value) && Object.hasOwn(value, "batteryland")
}

export function readExperimentMetadata(value: unknown): ExperimentMetadata {
  if (!isRecord(value) || !isRecord(value.batteryland)) return { ...emptyMetadata }
  const raw = value.batteryland
  const splitValue = isRecord(raw.split) ? raw.split : null
  const split =
    typeof splitValue?.id === "string" &&
    splitValue.id.trim() &&
    typeof splitValue.version === "number" &&
    Number.isInteger(splitValue.version)
      ? { id: splitValue.id.trim(), version: splitValue.version }
      : null
  return {
    name: typeof raw.name === "string" ? raw.name : "",
    split,
    federatedSplit: typeof raw.federated_split === "string" ? raw.federated_split.trim() : "",
    checkpoint: typeof raw.checkpoint === "string" ? raw.checkpoint.trim() : "",
  }
}

/** Add the BatteryLand-only request envelope to an older provider YAML draft once. */
export function hydrateExperimentYaml(text: string, experiment: Experiment): string {
  const parsed = parseYamlDocument(text)
  if (parsed.error || hasExperimentMetadata(parsed.value)) return text
  return updateExperimentMetadata(text, {
    name: experiment.name,
    split:
      experiment.split_id && typeof experiment.split_version === "number"
        ? { id: experiment.split_id, version: experiment.split_version }
        : null,
    federatedSplit: experiment.federated_split_id,
    checkpoint: experiment.checkpoint_id,
  })
}

/**
 * Update envelope values without rebuilding the rest of the YAML document.
 * Setting one split kind always removes the other so the request binding is
 * unambiguous, while omitted patch keys leave their current values untouched.
 */
export function updateExperimentMetadata(text: string, patch: ExperimentMetadataPatch): string {
  const parsed = parseYamlDocument(text)
  if (parsed.error) return text
  const document = parsed.document.clone()
  if (!isRecord(parsed.value.batteryland)) {
    document.set("batteryland", nodeify(document, {}))
  }
  if (patch.name !== undefined) document.setIn(["batteryland", "name"], patch.name)
  if (patch.split !== undefined) {
    if (patch.split) {
      document.setIn(["batteryland", "split"], nodeify(document, patch.split))
      document.deleteIn(["batteryland", "federated_split"])
    } else {
      document.deleteIn(["batteryland", "split"])
    }
  }
  if (patch.federatedSplit !== undefined) {
    if (patch.federatedSplit) {
      document.setIn(["batteryland", "federated_split"], patch.federatedSplit)
      document.deleteIn(["batteryland", "split"])
    } else {
      document.deleteIn(["batteryland", "federated_split"])
    }
  }
  if (patch.checkpoint !== undefined) {
    if (patch.checkpoint) document.setIn(["batteryland", "checkpoint"], patch.checkpoint)
    else document.deleteIn(["batteryland", "checkpoint"])
  }
  return serializeYaml(document)
}

/** Preserve current BatteryLand bindings when importing provider-only YAML. */
export function preserveExperimentMetadata(importedText: string, currentText: string): string {
  const imported = parseYamlDocument(importedText)
  const current = parseYamlDocument(currentText)
  if (imported.error || current.error || hasExperimentMetadata(imported.value)) return importedText
  const metadata = readExperimentMetadata(current.value)
  return updateExperimentMetadata(importedText, {
    name: metadata.name,
    split: metadata.split,
    federatedSplit: metadata.federatedSplit || null,
    checkpoint: metadata.checkpoint || null,
  })
}

export { emptyMetadata as emptyExperimentMetadata }
