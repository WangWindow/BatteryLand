import { Loader2 } from "lucide-react"
import type { Dispatch, SetStateAction } from "react"
import type { Battery } from "@/api/types"
import { Pager } from "@/components/common"
import { IndeterminateCheckbox } from "@/components/indeterminate-checkbox"
import { SearchField } from "@/components/list-toolbar"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { partitions, partLabel } from "@/lib/format"
import { cn } from "@/lib/utils"
import { RatioBar, RatioSlider } from "./ratios"

type Partition = (typeof partitions)[number]

/** Step two of the split wizard: ratio settings or a manual battery assignment table. */
export function PartitionStep({
  total,
  logicalDatasetName,
  manual,
  expandPending,
  onRatioMode,
  onManualMode,
  train,
  val,
  seed,
  onTrainChange,
  onValChange,
  onSeedChange,
  fillRest,
  onFillRestChange,
  search,
  onSearchChange,
  page,
  onPageChange,
  rows,
  assigned,
  onAssign,
  marked,
  onMarkedChange,
}: {
  total: number
  logicalDatasetName?: string
  manual: boolean
  expandPending: boolean
  onRatioMode: () => void
  onManualMode: () => void
  train: number
  val: number
  seed: number
  onTrainChange: (value: number) => void
  onValChange: (value: number) => void
  onSeedChange: (value: number) => void
  fillRest: boolean
  onFillRestChange: (value: boolean) => void
  search: string
  onSearchChange: (value: string) => void
  page: number
  onPageChange: (value: number) => void
  rows: Battery[]
  assigned: Record<string, Partition>
  onAssign: (ids: string[], part: Partition | "auto") => void
  marked: string[]
  onMarkedChange: Dispatch<SetStateAction<string[]>>
}) {
  const filtered = rows.filter((item) => item.file_name.toLowerCase().includes(search.toLowerCase()))
  const visible = filtered.slice((page - 1) * 60, page * 60)

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{total.toLocaleString()} 个已选电池</h2>
          {logicalDatasetName && (
            <p className="text-xs text-muted-foreground">来自逻辑数据集：{logicalDatasetName}</p>
          )}
        </div>
        <fieldset className="m-0 inline-flex min-w-0 rounded-lg bg-muted p-[3px]">
          <legend className="sr-only">分组方式</legend>
          <button
            type="button"
            aria-pressed={!manual}
            onClick={onRatioMode}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors",
              !manual
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            按比例
          </button>
          <button
            type="button"
            aria-pressed={manual}
            disabled={expandPending}
            onClick={onManualMode}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors disabled:opacity-50",
              manual
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {expandPending && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
            指定部分电池
          </button>
        </fieldset>
      </div>
      {!manual && (
        <>
          <p className="text-sm text-muted-foreground">
            默认按比例随机分配，相关电池会保持在同一分组；最终数量以后端计算结果为准。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">常用比例</span>
            {[
              [70, 15],
              [80, 10],
              [80, 0],
            ].map(([a, b]) => (
              <Button
                key={`${a}-${b}`}
                size="sm"
                variant="outline"
                onClick={() => {
                  onTrainChange(a)
                  onValChange(b)
                }}
              >
                {a}/{b}/{100 - a - b}
              </Button>
            ))}
          </div>
          <div className="flex flex-col gap-4">
            <RatioBar values={{ train, val, test: 100 - train - val }} />
            <div className="grid gap-4 sm:grid-cols-2">
              <RatioSlider
                id="train-ratio"
                label="训练集"
                value={train}
                max={100}
                onChange={(next) => {
                  onTrainChange(next)
                  if (val > 100 - next) onValChange(100 - next)
                }}
              />
              <RatioSlider
                id="val-ratio"
                label="验证集"
                value={val}
                max={100 - train}
                onChange={onValChange}
              />
            </div>
            <div className="flex max-w-xs flex-col gap-1.5">
              <label htmlFor="split-seed" className="text-sm font-medium">
                随机种子
              </label>
              <Input
                id="split-seed"
                type="number"
                min={0}
                max={4294967295}
                value={seed}
                onChange={(event) => onSeedChange(Number(event.target.value))}
              />
              <p className="text-xs text-muted-foreground">固定随机种子可以复现相同分组。</p>
            </div>
          </div>
        </>
      )}
      {manual && (
        <>
          <label htmlFor="fill-rest" className="flex w-fit items-center gap-2 text-sm">
            <Checkbox
              id="fill-rest"
              aria-label="未指定电池按比例分配"
              checked={fillRest}
              onChange={(event) => onFillRestChange(event.target.checked)}
            />
            未指定电池按比例分配
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <SearchField
              label="搜索电池成员"
              iconClassName="size-3.5"
              placeholder="搜索文件名…"
              value={search}
              onChange={(value) => {
                onSearchChange(value)
                onPageChange(1)
              }}
            />
            <span className="ml-auto text-xs text-muted-foreground">
              已指定 {Object.keys(assigned).length} / {rows.length}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor="wizard-select-page"
              className="flex items-center gap-2 text-xs text-muted-foreground"
            >
              <IndeterminateCheckbox
                id="wizard-select-page"
                label="选择本页电池"
                checked={visible.length > 0 && visible.every((item) => marked.includes(item.id))}
                indeterminate={
                  !visible.every((item) => marked.includes(item.id)) &&
                  visible.some((item) => marked.includes(item.id))
                }
                onChange={(checked) =>
                  onMarkedChange((old) =>
                    checked
                      ? [...new Set([...old, ...visible.map((item) => item.id)])]
                      : old.filter((id) => !visible.some((item) => item.id === id)),
                  )
                }
              />
              选择本页
            </label>
            <span className="ml-2 text-xs text-muted-foreground">指定为</span>
            {partitions.map((part) => (
              <Button
                size="sm"
                variant="outline"
                key={part}
                disabled={!marked.length}
                title={!marked.length ? "请先勾选电池" : undefined}
                onClick={() => {
                  onAssign(marked, part)
                  onMarkedChange([])
                }}
              >
                {partLabel[part]}
              </Button>
            ))}
            <Button
              size="sm"
              variant="ghost"
              disabled={!marked.length}
              title={!marked.length ? "请先勾选电池" : undefined}
              onClick={() => {
                onAssign(marked, "auto")
                onMarkedChange([])
              }}
            >
              取消指定
            </Button>
            {!marked.length && <span className="text-xs text-muted-foreground">请先勾选电池</span>}
            <span className="ml-auto text-xs text-muted-foreground">已勾选 {marked.length} 个</span>
          </div>
          <div className="overflow-hidden rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-12">
                    <span className="sr-only">选择</span>
                  </TableHead>
                  <TableHead>电池文件</TableHead>
                  <TableHead className="w-40">分组</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell>
                      <Checkbox
                        aria-label={`选择 ${item.file_name}`}
                        checked={marked.includes(item.id)}
                        onChange={(event) =>
                          onMarkedChange((old) =>
                            event.target.checked ? [...old, item.id] : old.filter((id) => id !== item.id),
                          )
                        }
                      />
                    </TableCell>
                    <TableCell className="font-mono text-xs">{item.file_name}</TableCell>
                    <TableCell>
                      <NativeSelect
                        aria-label={`分配 ${item.file_name}`}
                        size="sm"
                        value={assigned[item.id] ?? "auto"}
                        onChange={(event) => onAssign([item.id], event.target.value as Partition | "auto")}
                      >
                        <NativeSelectOption value="auto">按比例</NativeSelectOption>
                        <NativeSelectOption value="train">训练集</NativeSelectOption>
                        <NativeSelectOption value="val">验证集</NativeSelectOption>
                        <NativeSelectOption value="test">测试集</NativeSelectOption>
                      </NativeSelect>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {filtered.length > 60 && (
            <Pager page={page} size={60} total={filtered.length} onChange={onPageChange} />
          )}
        </>
      )}
    </div>
  )
}
