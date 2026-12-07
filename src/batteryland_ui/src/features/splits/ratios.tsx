import { partitions } from "@/lib/format"
import { cn } from "@/lib/utils"
import { partitionColor } from "./model"

export function RatioBar({ values }: { values: Record<(typeof partitions)[number], number> }) {
  const total = values.train + values.val + values.test
  return (
    <div className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
      {total > 0 &&
        partitions.map((part) =>
          values[part] > 0 ? (
            <div
              key={part}
              className={cn("h-full first:rounded-l-full last:rounded-r-full", partitionColor[part])}
              style={{ width: `${(values[part] / total) * 100}%` }}
            />
          ) : null,
        )}
    </div>
  )
}

export function RatioSlider({
  id,
  label,
  value,
  max,
  onChange,
}: {
  id: string
  label: string
  value: number
  max: number
  onChange: (value: number) => void
}) {
  const percent = max > 0 ? Math.min(100, (value / max) * 100) : 0
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="flex items-center justify-between text-sm">
        <span>{label}</span>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">{value}%</span>
      </label>
      <input
        id={id}
        type="range"
        min="0"
        max={max}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        style={{
          background: `linear-gradient(to right, var(--primary) ${percent}%, var(--muted) ${percent}%)`,
        }}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-background [&::-moz-range-thumb]:bg-primary [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-background [&::-webkit-slider-thumb]:bg-primary [&::-webkit-slider-thumb]:shadow-sm"
      />
    </div>
  )
}
