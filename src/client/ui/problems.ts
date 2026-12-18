import { useSyncExternalStore } from "react"
import type { Purpose } from "../../contracts/http/environments"
import type { Task } from "../../contracts/http/system"

interface Problem {
  scope: string
  message: string
  details: string
  key: string
  at: number
  count: number
  task?: Task
  purpose?: Purpose
  environment?: string
}

let entries: Problem[] = []
const listeners = new Set<() => void>()
function publish(next: Problem[]) {
  entries = next
  for (const notify of listeners) notify()
}
function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => {
    listeners.delete(notify)
  }
}

export const useProblems = () => useSyncExternalStore(subscribe, () => entries)
export const clearProblems = () => publish([])
export const inspectProblems = () => window.dispatchEvent(new Event("batteryland:problems"))

export function description(error: unknown) {
  return (error instanceof Error ? error.message : String(error ?? "未知异常")).slice(0, 1200)
}

/** Keep diagnostics in this tab only. Never record request bodies, search terms or edited documents. */
export function reportProblem(
  scope: string,
  error: unknown,
  context = "",
  target: Pick<Problem, "task" | "purpose" | "environment"> = {},
) {
  if (error instanceof Error && error.name === "AbortError") return
  const message = description(error)
  const details = [context, error instanceof Error && error.stack].filter(Boolean).join("\n").slice(0, 6000)
  const key = [scope, message, target.task?.id, target.purpose, target.environment].join("\n")
  const previous = entries.find((entry) => entry.key === key)
  const next = { scope, message, details, key, at: Date.now(), count: (previous?.count ?? 0) + 1, ...target }
  publish([next, ...entries.filter((entry) => entry.key !== key).slice(0, 49)])
}

export function listenForErrors() {
  window.addEventListener("error", (event) => {
    if (event.error || event.message) reportProblem("工作台", event.error ?? event.message)
  })
  window.addEventListener("unhandledrejection", (event) => reportProblem("异步操作", event.reason))
}
