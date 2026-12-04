import { useMemo, useState } from "react"
import { Field, FieldLabel } from "../../components/ui/field"
import { NativeSelect, NativeSelectOption } from "../../components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table"
import { cn } from "../../lib/utils"
import type { CommonBattery, ComparedRun } from "./data"

type SortMode = "target" | "max-error"

function relativeError(battery: CommonBattery, run: ComparedRun): number {
  return Math.abs(battery.predictions[run.id] - battery.target) / battery.target
}

function percent(value: number): string {
  return `${(value * 100).toFixed(2)}%`
}

export function ErrorHeatmap({ runs, batteries }: { runs: ComparedRun[]; batteries: CommonBattery[] }) {
  const [sortMode, setSortMode] = useState<SortMode>("target")
  const ordered = useMemo(() => {
    const copy = [...batteries]
    if (sortMode === "max-error") {
      return copy.sort((first, second) => {
        const firstMax = Math.max(...runs.map((run) => relativeError(first, run)))
        const secondMax = Math.max(...runs.map((run) => relativeError(second, run)))
        return secondMax - firstMax || first.target - second.target
      })
    }
    return copy.sort(
      (first, second) => first.target - second.target || first.fileName.localeCompare(second.fileName),
    )
  }, [batteries, runs, sortMode])

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Field className="w-56">
        <FieldLabel htmlFor="mm-heatmap-sort">电池排序</FieldLabel>
        <NativeSelect
          id="mm-heatmap-sort"
          aria-label="电池排序"
          className="w-full"
          value={sortMode}
          onChange={(event) => setSortMode(event.target.value as SortMode)}
        >
          <NativeSelectOption value="target">按真实寿命升序</NativeSelectOption>
          <NativeSelectOption value="max-error">按最大误差降序</NativeSelectOption>
        </NativeSelect>
      </Field>

      <div className="max-h-[680px] overflow-auto rounded-lg border border-border">
        <Table className="min-w-[760px]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-10 bg-muted/40 px-3 text-xs text-muted-foreground">测试电池</TableHead>
              <TableHead className="h-10 bg-muted/40 px-3 text-xs text-muted-foreground">真实EOL</TableHead>
              {runs.map((run) => (
                <TableHead key={run.id} className="h-10 bg-muted/40 px-3 text-xs text-muted-foreground">
                  <span className="block">{run.model}</span>
                  <span className="block text-[11px] font-normal">预测值 / 相对误差</span>
                </TableHead>
              ))}
              <TableHead className="h-10 bg-muted/40 px-3 text-xs text-muted-foreground">最优模型</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ordered.map((battery) => {
              const errors = runs.map((run) => ({ run, value: relativeError(battery, run) }))
              const best = Math.min(...errors.map((item) => item.value))
              const winners = errors.filter((item) => Math.abs(item.value - best) <= 1e-12)
              return (
                <TableRow key={battery.key}>
                  <TableHead
                    scope="row"
                    className="max-w-[220px] truncate px-3 py-2 text-xs font-normal"
                    title={battery.fileName}
                  >
                    {battery.id}
                  </TableHead>
                  <TableCell className="px-3 py-2 text-right tabular-nums">
                    {battery.target.toFixed(0)}
                  </TableCell>
                  {errors.map(({ run, value }) => {
                    const isBest = Math.abs(value - best) <= 1e-12
                    return (
                      <TableCell
                        key={run.id}
                        className={cn("px-3 py-2 text-right tabular-nums", isBest && "bg-success/10")}
                      >
                        <span className="block font-medium">{battery.predictions[run.id].toFixed(2)}</span>
                        <span
                          className={cn(
                            "block text-[11px]",
                            isBest ? "text-success" : "text-muted-foreground",
                          )}
                        >
                          {percent(value)}
                        </span>
                        {isBest && <span className="sr-only">最优</span>}
                      </TableCell>
                    )
                  })}
                  <TableCell className="px-3 py-2 text-xs">
                    {winners.map((item) => item.run.model).join("、")}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
