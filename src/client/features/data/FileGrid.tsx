import { SelectionArea, type VanillaSelectionArea } from "@viselect/react"
import { Checkbox } from "antd"
import { FileChartLine, Folder } from "lucide-react"
import { type ReactNode, useEffect, useId, useRef } from "react"
import type { Group, IndexedFile } from "../../../contracts/http/data"
import { count, size } from "../../ui/format"
import { labelStatus } from "./FileDetails"
import "./grid.css"

interface GridProps {
  label: string
  children: ReactNode
  busy: boolean
  onSelect: (ids: string[], selected: boolean) => void
}

function clearPreview(selection: VanillaSelectionArea) {
  for (const tile of selection.getSelectables()) tile.removeAttribute("data-marquee")
}

function marqueeAction(tiles: Element[], forceRemove: boolean) {
  return forceRemove || tiles.every((tile) => tile.getAttribute("data-selected") === "true") ? "remove" : "add"
}

/** Preview locally during drag, then publish one selection on release. */
export function FileGrid({ label, children, busy, onSelect }: GridProps) {
  const id = useId()
  const drag = useRef<VanillaSelectionArea | null>(null)
  const dragged = useRef(false)
  const forceRemove = useRef(false)
  useEffect(() => {
    const cancel = () => {
      const selection = drag.current
      if (!selection) return
      drag.current = null
      clearPreview(selection)
      selection.cancel()
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel()
    }
    window.addEventListener("blur", cancel)
    window.addEventListener("keydown", onEscape)
    return () => {
      window.removeEventListener("blur", cancel)
      window.removeEventListener("keydown", onEscape)
      cancel()
    }
  }, [])
  return (
    <SelectionArea
      className="file-grid-scroll"
      selectables={`[id="${id}"] > [data-tile-id]`}
      selectionAreaClass="file-marquee"
      features={{ singleTap: { allow: false }, touch: false }}
      behaviour={{ startThreshold: { x: 5, y: 5 }, scrolling: { startScrollMargins: { y: 44 } } }}
      onBeforeStart={({ event }) => {
        const target = event?.target
        return !busy && target instanceof Element && !target.closest("input,label,[data-no-marquee]")
      }}
      onStart={({ selection, event }) => {
        drag.current = selection
        dragged.current = true
        forceRemove.current = Boolean(event?.altKey)
        selection.clearSelection(true, true)
      }}
      onMove={({ store }) => {
        if (!store.changed.added.length && !store.changed.removed.length) return
        for (const tile of store.changed.removed) tile.removeAttribute("data-marquee")
        // Crossing a single unchecked tile changes the preview for the whole rectangle.
        const action = marqueeAction(store.selected, forceRemove.current)
        for (const tile of store.selected) {
          if (tile.getAttribute("data-marquee") !== action) tile.setAttribute("data-marquee", action)
        }
      }}
      onStop={({ store, selection }) => {
        if (!drag.current) return
        drag.current = null
        clearPreview(selection)
        const ids = store.selected.flatMap((tile) => {
          const value = tile.getAttribute("data-tile-id")
          return value ? [value] : []
        })
        if (!busy && ids.length) onSelect(ids, marqueeAction(store.selected, forceRemove.current) === "add")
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
      <ul id={id} aria-label={label} className="file-grid">
        {children}
      </ul>
    </SelectionArea>
  )
}

interface TileProps {
  busy: boolean
  onSelect: (selected: boolean) => void
  onOpen: () => void
}

export function FolderTile({ group, busy, onSelect, onOpen }: TileProps & { group: Group }) {
  const { selected, files, name } = group
  const checked = files > 0 && selected === files
  const partial = selected > 0 && selected < files
  return (
    <li data-tile-id={name} className="file-tile folder-tile" data-selected={partial ? "mixed" : checked}>
      <Checkbox
        className="tile-check"
        aria-label={`选择整个 ${name}`}
        disabled={busy}
        checked={checked}
        indeterminate={partial}
        onChange={(e) => onSelect(e.target.checked)}
      />
      <button
        type="button"
        className="tile-body"
        onClick={onOpen}
        aria-label={`打开文件夹 ${name}`}
        title={`${name} · ${count(files)} 个文件 · ${size(group.bytes)}`}
      >
        <Folder size={46} aria-hidden="true" className="tile-icon" />
        <span className="tile-name">{name}</span>
        <small>{selected ? `已选 ${count(selected)} / ${count(files)}` : `${count(files)} 个文件`}</small>
      </button>
    </li>
  )
}

export function BatteryTile({
  file,
  busy,
  onSelect,
  onOpen,
  actions,
  showFolder,
}: TileProps & { file: IndexedFile; actions: ReactNode; showFolder: boolean }) {
  const path = `${file.group}/${file.name}`
  return (
    <li data-tile-id={file.id} className="file-tile battery-tile" data-selected={file.selected}>
      <Checkbox
        className="tile-check"
        aria-label={`选择 ${path}`}
        checked={file.selected}
        disabled={busy}
        onChange={(e) => onSelect(e.target.checked)}
      />
      <button
        type="button"
        className="tile-body"
        aria-haspopup="dialog"
        aria-label={`查看文件详情 ${path}`}
        title={`${path} · ${size(file.bytes)}`}
        onClick={onOpen}
      >
        <FileChartLine size={39} aria-hidden="true" className="tile-icon" />
        <span className="tile-name">{file.name}</span>
        <small className="truncate">
          {showFolder && `${file.group} · `}
          {file.cycles === null ? labelStatus(file) : `${count(file.cycles)} 圈`}
        </small>
      </button>
      <div className="tile-actions" data-no-marquee>
        {actions}
      </div>
    </li>
  )
}
