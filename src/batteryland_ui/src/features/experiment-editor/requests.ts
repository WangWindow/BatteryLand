import type { Validation } from "../../api/types"
import type { ExperimentEnvelope } from "./schema-model"

/**
 * Request bodies for the two server calls the editor makes.  The YAML decides
 * the partition mode: batteryland.federated always means the computed mode,
 * even when the edited experiment already stores a federated row id.
 */

export type ValidationPayload = {
  config_text: string
  checkpoint_id: string | null
  split_id?: string | null
  split_version?: number | null
  federated_split_id?: string | null
}

export type ExperimentWritePayload = {
  name: string
  config_text: string
  split_text: string
  receipt: Record<string, unknown>
  checkpoint_id: string | null
  split_id?: string | null
  split_version?: number | null
  federated_split_id?: string | null
}

export function validationPayload(envelope: ExperimentEnvelope, configText: string): ValidationPayload {
  const base: ValidationPayload = {
    config_text: configText,
    checkpoint_id: envelope.checkpoint || null,
  }
  if (envelope.hasFederated) {
    return {
      ...base,
      split_id: envelope.split?.id ?? null,
      split_version: envelope.split?.version ?? null,
    }
  }
  if (envelope.federatedSplit) {
    return { ...base, federated_split_id: envelope.federatedSplit }
  }
  return {
    ...base,
    split_id: envelope.split?.id ?? null,
    split_version: envelope.split?.version ?? null,
  }
}

export function experimentWritePayload(
  envelope: ExperimentEnvelope,
  configText: string,
  result: Validation,
): ExperimentWritePayload {
  const base: ExperimentWritePayload = {
    name: envelope.name,
    config_text: configText,
    split_text: result.split_text,
    receipt: result.receipt,
    checkpoint_id: envelope.checkpoint || null,
  }
  if (envelope.hasFederated) {
    return {
      ...base,
      split_id: envelope.split?.id ?? null,
      split_version: envelope.split?.version ?? null,
    }
  }
  if (envelope.federatedSplit) {
    return { ...base, federated_split_id: envelope.federatedSplit }
  }
  return {
    ...base,
    split_id: envelope.split?.id ?? null,
    split_version: envelope.split?.version ?? null,
  }
}
