import { Button, InputNumber, Popover, Select } from "antd"
import { useMemo, useState } from "react"
import { count } from "../../ui/format"
import { type Cell, closestCycle, ordered } from "./measurements"
import type { ReferenceCycle } from "./useSignalWindow"

/** Non-increasing source numbers can occur after a reset. Prefer the nearest occurrence to the current record. */
function nearest(cell: Cell, index: number, value: number) {
  const records = cell.preview.cycles
  if (ordered(records)) return closestCycle(records, value, true)
  let match = -1,
    delta = Infinity
  for (const [i, r] of records.entries()) {
    if (r.number === null) continue
    const difference = Math.abs(value - r.number)
    if (difference < delta || (difference === delta && Math.abs(index - i) < Math.abs(index - match))) {
      match = i
      delta = difference
    }
  }
  return match
}

interface JumpProps {
  cell: Cell
  index: number
  reference?: boolean
  onPick: (index: number) => void
}

export function CycleJump({ cell, index, reference, onPick }: JumpProps) {
  const [open, setOpen] = useState(false)
  const [input, setInput] = useState<number | null>(null)
  const records = cell.preview.cycles
  const current = records[index]?.number
  const match = useMemo(() => (input === null ? -1 : nearest(cell, index, input)), [cell, index, input])
  const number = records[match]?.number
  const label = reference ? "参照循环号" : "跳转到原始循环号"
  const accept = () => {
    if (match < 0) return
    onPick(match)
    setOpen(false)
  }
  return (
    <Popover
      open={open}
      trigger="click"
      placement="bottom"
      onOpenChange={(visible) => {
        setOpen(visible)
        if (visible) setInput(current ?? null)
      }}
      content={
        <div>
          <div className="step-controls">
            <InputNumber aria-label={label} value={input} precision={0} onChange={setInput} onPressEnter={accept} />
            <Button size="small" type="primary" disabled={match < 0} onClick={accept}>
              定位
            </Button>
          </div>
          <p className="fine-print">
            {match < 0
              ? "请输入原始循环号"
              : `${number === input ? "匹配" : "最接近的记录为"}循环 ${number} · 第 ${count(match + 1)} 条`}
          </p>
        </div>
      }
    >
      <Button size="small" type="link" aria-label={label}>
        {reference ? "参照" : "原始"}循环 {current ?? "—"}
      </Button>
    </Popover>
  )
}

export function referenceFor(cell: Cell, index: number): ReferenceCycle | undefined {
  const record = cell.preview.cycles[index]
  if (!record) return undefined
  return {
    sourceId: cell.file.sourceId,
    fileId: cell.file.id,
    digest: cell.preview.digest,
    cycle: index,
    points: record.points,
    durationS: record.durationS,
    nominalAh: cell.preview.metadata.nominalAh,
    label: `${cell.label} · 第 ${count(index + 1)} 条`,
  }
}

export function ReferencePicker({
  cells,
  reference,
  onChange,
}: {
  cells: Cell[]
  reference: ReferenceCycle
  onChange: (v: ReferenceCycle | undefined) => void
}) {
  const cell = cells.find((c) => c.file.id === reference.fileId)
  if (!cell) return null
  return (
    <>
      <span>参照</span>
      {cells.length > 1 ? (
        <Select
          size="small"
          aria-label="选择参照电池"
          value={cell.file.id}
          options={cells.map((item) => ({ value: item.file.id, label: item.label }))}
          onChange={(id) => {
            const target = cells.find((c) => c.file.id === id)
            if (!target) return
            const current = cell.preview.cycles[reference.cycle]?.number
            const match = current != null ? nearest(target, 0, current) : -1
            onChange(
              referenceFor(target, match < 0 ? Math.min(reference.cycle, target.preview.cycles.length - 1) : match),
            )
          }}
        />
      ) : (
        <span className="truncate" title={cell.file.name}>
          {cell.label}
        </span>
      )}
      <InputNumber
        size="small"
        aria-label="参照记录序号"
        min={1}
        max={cell.preview.cycles.length}
        value={reference.cycle + 1}
        precision={0}
        onChange={(n) => {
          if (n && cell.preview.cycles[n - 1]) onChange(referenceFor(cell, n - 1))
        }}
      />
      <CycleJump cell={cell} index={reference.cycle} reference onPick={(i) => onChange(referenceFor(cell, i))} />
    </>
  )
}
