import { useSyncExternalStore } from "react"

const hash = () => window.location.hash

function subscribe(notify: () => void) {
  window.addEventListener("hashchange", notify)
  return () => window.removeEventListener("hashchange", notify)
}

export const useAddress = () => useSyncExternalStore(subscribe, hash)

/** Only supplemental views own hashes. Leaving them must preserve the editor session. */
export function returnToWorkbench() {
  if (!/^#(docs|settings|environment)\//.test(hash())) return
  history.pushState(null, "", location.pathname + location.search)
  window.dispatchEvent(new HashChangeEvent("hashchange"))
}
