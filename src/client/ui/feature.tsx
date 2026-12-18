import { createElement, type FunctionComponent, use } from "react"

// React.lazy retains a rejected promise. Cache successes and retry only the failed loader on user request.
const failed = new Set<() => void>()

export function retryFailedImports() {
  for (const reset of failed) reset()
  failed.clear()
}

export function feature<P extends object>(load: () => Promise<{ default: FunctionComponent<P> }>) {
  let pending: ReturnType<typeof load> | undefined
  const reset = () => {
    pending = undefined
  }
  // biome-ignore lint/correctness/noComponentHookFactories: Created once at module scope, like React.lazy.
  return function Feature(props: P) {
    pending ??= load().catch((error: unknown) => {
      failed.add(reset)
      throw error
    })
    return createElement(use(pending).default, props)
  }
}
