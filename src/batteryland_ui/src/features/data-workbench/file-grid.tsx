import { SelectionArea } from "@viselect/react"
import { type ReactNode, useId, useRef } from "react"
import { cn } from "@/lib/utils"

/** Preview intersections while dragging, then update the persistent basket once on release. */
export function FileGrid({
  label,
  children,
  className,
  onSelect,
}: {
  label: string
  children: ReactNode
  className?: string
  onSelect: (ids: ReadonlySet<string>, checked: boolean) => void
}) {
  const id = useId()
  const dragged = useRef(false)
  const subtract = useRef(false)

  return (
    <SelectionArea
      className={cn(
        "select-none pointer-fine:max-h-[max(22rem,calc(100dvh-15rem))] pointer-fine:overflow-y-auto",
        className,
      )}
      selectables={`[id="${id}"] > [data-tile-id]`}
      selectionAreaClass="file-marquee"
      features={{ singleTap: { allow: false }, touch: false }}
      behaviour={{ startThreshold: { x: 5, y: 5 }, scrolling: { startScrollMargins: { y: 48 } } }}
      onBeforeStart={({ event }) => {
        const target = event?.target
        return target instanceof Element && !target.closest("input, [data-no-marquee]")
      }}
      onStart={({ selection, event }) => {
        dragged.current = true
        subtract.current = Boolean(event?.altKey)
        selection.clearSelection(true, true)
      }}
      onMove={({ store }) => {
        for (const tile of store.changed.added) {
          tile.setAttribute("data-marquee", subtract.current ? "remove" : "add")
        }
        for (const tile of store.changed.removed) tile.removeAttribute("data-marquee")
      }}
      onStop={({ store, selection }) => {
        const ids = new Set<string>()
        for (const tile of selection.getSelectables()) tile.removeAttribute("data-marquee")
        for (const tile of store.selected) {
          const tileId = tile.getAttribute("data-tile-id")
          if (tileId) ids.add(tileId)
        }
        if (ids.size) onSelect(ids, !subtract.current)
      }}
      onPointerDownCapture={() => {
        dragged.current = false
      }}
      onClickCapture={(event) => {
        if (dragged.current && event.detail !== 0) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
    >
      <ul
        id={id}
        aria-label={label}
        className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] sm:p-4"
      >
        {children}
      </ul>
    </SelectionArea>
  )
}
