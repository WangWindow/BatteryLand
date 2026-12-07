import type { PointerEvent as ReactPointerEvent } from "react"
import { useCallback, useEffect, useRef, useState } from "react"
import type { Battery } from "@/api/types"

/**
 * Mouse-drag range selection over the battery cards. A click after dragging is
 * suppressed so the drag only extends the selection instead of toggling a card.
 */
export function useBatteryDrag(
  sourceId: string,
  onSelectRange: (first: number, last: number) => void,
  onToggle: (battery: Battery) => void,
) {
  const [dragged, setDragged] = useState(false)
  const drag = useRef<{ sourceId: string; startIndex: number; moved: boolean } | null>(null)
  const pendingDragClick = useRef(false)

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>, index: number) {
    if (event.pointerType !== "mouse" || event.button !== 0) return
    drag.current = { sourceId, startIndex: index, moved: false }
  }

  function enterDrag(event: ReactPointerEvent<HTMLButtonElement>, index: number) {
    const current = drag.current
    if (!current || event.buttons !== 1 || current.sourceId !== sourceId) return
    if (current.startIndex !== index) {
      current.moved = true
      pendingDragClick.current = true
      setDragged(true)
      onSelectRange(current.startIndex, index)
    }
  }

  const finishDrag = useCallback(() => {
    if (drag.current?.moved) pendingDragClick.current = true
    drag.current = null
    setDragged(false)
  }, [])

  useEffect(() => {
    if (!dragged) return
    window.addEventListener("pointerup", finishDrag)
    window.addEventListener("pointercancel", finishDrag)
    return () => {
      window.removeEventListener("pointerup", finishDrag)
      window.removeEventListener("pointercancel", finishDrag)
    }
  }, [dragged, finishDrag])

  function handleClick(battery: Battery) {
    if (pendingDragClick.current) {
      pendingDragClick.current = false
      return
    }
    onToggle(battery)
  }

  return { startDrag, enterDrag, finishDrag, handleClick }
}
