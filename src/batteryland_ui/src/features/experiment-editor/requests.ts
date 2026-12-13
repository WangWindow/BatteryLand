import type { RoomSettings } from "../../api/client/experiments"
import type { Validation } from "../../api/types"
import type { ExperimentEnvelope } from "./schema-model"

/**
 * Request bodies for the server calls the editor makes.  A federated
 * experiment names no dataset: its YAML only carries the server room settings,
 * so validation sends the document and an optional checkpoint.  The contract
 * is documented in docs/architecture/federated-learning.md.
 */

export type ValidationPayload = {
  config_text: string
  checkpoint_id: string | null
  /** Absent for a federated experiment. */
  split_id?: string | null
  split_version?: number | null
}

export type ExperimentWritePayload = {
  name: string
  config_text: string
  split_text: string
  receipt: Record<string, unknown>
  checkpoint_id: string | null
  /** Null for a federated experiment; every client picks its own dataset. */
  split_id?: string | null
  split_version?: number | null
  federated: RoomSettings | null
}

export function validationPayload(
  envelope: ExperimentEnvelope,
  configText: string,
  federated = envelope.hasFederated,
): ValidationPayload {
  const base: ValidationPayload = {
    config_text: configText,
    checkpoint_id: envelope.checkpoint || null,
  }
  if (federated) return base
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
  federated = envelope.hasFederated,
): ExperimentWritePayload {
  const base: ExperimentWritePayload = {
    name: envelope.name,
    config_text: configText,
    split_text: result.split_text,
    receipt: result.receipt,
    checkpoint_id: envelope.checkpoint || null,
    federated: null,
  }
  if (federated) {
    return {
      ...base,
      split_id: null,
      split_version: null,
      federated: result.federated ?? null,
    }
  }
  return {
    ...base,
    split_id: envelope.split?.id ?? null,
    split_version: envelope.split?.version ?? null,
  }
}
