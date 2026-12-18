import { useEffect, useRef, useState } from "react"

/** Tables resize when the resource tree or the log panel moves, without a window resize. */
export function useBox() {
  const ref = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState({ width: window.innerWidth, height: 400 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      const width = el.clientWidth,
        height = el.clientHeight
      if (width)
        setBox((current) => (current.width === width && current.height === height ? current : { width, height }))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return { ref, ...box }
}
