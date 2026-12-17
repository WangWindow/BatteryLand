/** Browser preferences are optional. A blocked or full storage area must not interrupt local editing. */
export function getPreference(key: string) {
  try {
    return localStorage.getItem(`batteryland.${key}`)
  } catch {
    return null
  }
}

export function setPreference(key: string, value: string) {
  try {
    localStorage.setItem(`batteryland.${key}`, value)
  } catch {
    // React retains the current value for this session.
  }
}
