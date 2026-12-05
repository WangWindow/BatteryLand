import { useEffect, useRef, useState } from "react"

/**
 * Report when an element approaches the viewport. Charts and data tables that
 * sit far below the fold use this to defer their query and canvas until needed.
 * `once` keeps the element mounted after the first reveal. A changed `resetKey`
 * re-evaluates visibility, which matters when async content above the element
 * moves it after the first layout.
 */
export function useInView<T extends Element>(
  rootMargin = "400px",
  once = true,
  resetKey?: string,
): [(element: T | null) => void, boolean] {
  const [element, setElement] = useState<T | null>(null)
  const [inView, setInView] = useState(false)
  const keyRef = useRef(resetKey)

  useEffect(() => {
    if (keyRef.current === resetKey) return
    keyRef.current = resetKey
    setInView(false)
  }, [resetKey])

  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey re-observes after async layout shifts.
  useEffect(() => {
    if (!element) return
    if (typeof IntersectionObserver === "undefined") {
      setInView(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return
        setInView(true)
        if (once) observer.disconnect()
      },
      { rootMargin },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, once, resetKey, rootMargin])

  // Do not expose a stale "visible" result from the previous layout in the
  // render where the reset key changes; the query would otherwise start once
  // before the observer re-checks.
  return [setElement, inView && keyRef.current === resetKey]
}
