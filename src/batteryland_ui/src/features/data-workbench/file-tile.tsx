import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

/** Keep mouse controls out of the way of the icons but visible on touch and keyboard focus. */
export function FileTile({
  id,
  selected,
  checkbox,
  children,
}: {
  id?: string
  selected: boolean
  checkbox: ReactNode
  children: ReactNode
}) {
  return (
    <li
      data-tile-id={id}
      className={cn(
        "group relative min-w-0 rounded-lg transition-colors hover:bg-muted",
        selected && "bg-primary/10 ring-1 ring-primary/40 hover:bg-primary/15",
        "data-[marquee=add]:bg-primary/15 data-[marquee=add]:ring-1 data-[marquee=add]:ring-primary/60",
        "data-[marquee=remove]:bg-destructive/10 data-[marquee=remove]:ring-1 data-[marquee=remove]:ring-destructive/50",
      )}
    >
      {children}
      <div
        className={cn(
          "absolute top-2 left-2 flex",
          !selected && "pointer-fine:opacity-0 group-focus-within:opacity-100 group-hover:opacity-100",
        )}
      >
        {checkbox}
      </div>
    </li>
  )
}

export function FolderIcon() {
  return (
    <span
      aria-hidden="true"
      className="relative my-1 block h-14 w-18 max-sm:mt-3 max-sm:w-3/5 max-sm:max-w-18 drop-shadow-sm"
    >
      <span className="absolute inset-x-0 top-1.5 bottom-0 rounded-md bg-primary" />
      <span className="absolute top-0 left-0 h-4 w-8 skew-x-[18deg] rounded-t-md bg-primary" />
      <span className="absolute inset-x-1 top-2.5 h-4 rounded-t bg-primary-foreground/90" />
      <span className="absolute inset-x-0 top-3.5 bottom-0 rounded-md bg-primary">
        <span className="absolute inset-0 rounded-md bg-linear-to-b from-primary-foreground/50 to-primary-foreground/15" />
      </span>
    </span>
  )
}

export function BatteryFileIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 56 64" className="size-16 text-info drop-shadow-sm">
      <path
        d="M5 6a4 4 0 0 1 4-4h25l17 17v39a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4Z"
        className="fill-card stroke-border"
      />
      <path d="M34 2v13a4 4 0 0 0 4 4h13Z" className="fill-info/20" />
      <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="14" y="15" width="13" height="7" rx="1.5" />
        <path d="M30 17.5v2M14 34l6 1 4 4 6-1 6 6 3 1 4 6" />
        <path d="M14 52h28" opacity=".25" />
      </g>
    </svg>
  )
}
