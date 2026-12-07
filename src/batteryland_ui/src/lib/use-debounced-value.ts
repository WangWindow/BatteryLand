import { useEffect, useState } from "react"

/**
 * Keeps list filters from refetching on every keystroke: the raw value drives
 * the input, the delayed value drives queries.
 */
export function useDebouncedValue<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay)
    return () => window.clearTimeout(timer)
  }, [value, delay])
  return debounced
}
