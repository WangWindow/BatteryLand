import type { Validation } from "../api/types"

export type ValidationState = {
  validation: Validation
  fingerprint: string
}

export function validationFingerprint(
  configText: string,
  splitId: string,
  splitVersion: number,
  checkpointId = "",
): string {
  return `${splitId}\u0000${splitVersion}\u0000${checkpointId}\u0000${configText}`
}

export function currentValidation(state: ValidationState | null, fingerprint: string): Validation | null {
  return state?.fingerprint === fingerprint ? state.validation : null
}
