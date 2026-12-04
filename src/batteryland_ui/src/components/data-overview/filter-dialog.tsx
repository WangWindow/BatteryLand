import { Search } from "lucide-react"
import { Modal } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect } from "@/components/ui/native-select"
import { FilterChips } from "./filter-chips"
import {
  applyFieldFilters,
  type ClassificationRow,
  type FilterChip,
  type Filters,
  FLOW_DIMENSIONS,
  formatCount,
  LABEL_OPTIONS,
  optionValues,
  setLabelFilter,
  setSearchFilter,
} from "./model"

function FilterSelect({
  id,
  label,
  value,
  values,
  allLabel,
  onChange,
}: {
  id: string
  label: string
  value: string
  values: string[]
  allLabel: string
  onChange: (value: string) => void
}) {
  return (
    <label htmlFor={id} className="grid gap-1.5 text-xs font-medium text-foreground">
      {label}
      <NativeSelect
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full"
        aria-label={label}
      >
        <option value="">{allLabel}</option>
        {values.map((item) => (
          <option key={item} value={item}>
            {item}
          </option>
        ))}
      </NativeSelect>
    </label>
  )
}

export function BatteryFilterDialog({
  open,
  rows,
  filters,
  filteredCount,
  canUndo,
  canClear,
  onChange,
  onClear,
  onUndo,
  onRemoveChip,
  onClose,
}: {
  open: boolean
  rows: ClassificationRow[]
  filters: Filters
  filteredCount: number
  canUndo: boolean
  canClear: boolean
  onChange: (next: Filters) => void
  onClear: () => void
  onUndo: () => void
  onRemoveChip: (id: FilterChip["id"]) => void
  onClose: () => void
}) {
  if (!open) return null
  const fields = FLOW_DIMENSIONS.map(({ key, label }) => (
    <FilterSelect
      key={key}
      id={`filter-${key}`}
      label={label}
      value={filters.fields[key] ?? ""}
      values={optionValues(rows, key)}
      allLabel={`全部${label}`}
      onChange={(value) => onChange(applyFieldFilters(filters, [[key, value]]))}
    />
  ))

  return (
    <Modal
      title="筛选电池"
      onClose={onClose}
      wide
      footer={
        <>
          <div className="mr-auto flex flex-wrap items-center gap-2">
            <Button variant="ghost" size="sm" disabled={!canUndo} onClick={onUndo}>
              撤销上一步
            </Button>
            <Button variant="ghost" size="sm" disabled={!canClear} onClick={onClear}>
              清空筛选
            </Button>
          </div>
          <Button size="sm" onClick={onClose}>
            完成
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-xs text-muted-foreground">
          分类来自文件中的原始字段；同义写法已归并，原始值仍保留。
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {fields.slice(0, 5)}
          <label htmlFor="filter-label" className="grid gap-1.5 text-xs font-medium text-foreground">
            寿命标签
            <NativeSelect
              id="filter-label"
              value={filters.label}
              onChange={(event) => onChange(setLabelFilter(filters, event.target.value as Filters["label"]))}
              className="w-full"
              aria-label="寿命标签"
            >
              {LABEL_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </NativeSelect>
          </label>
        </div>
        <fieldset className="rounded-lg border border-border px-3 py-3">
          <legend className="px-1 text-xs font-medium text-muted-foreground">测试工况</legend>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{fields.slice(5)}</div>
        </fieldset>
        <div className="grid gap-1.5 text-xs font-medium text-foreground">
          <label htmlFor="filter-search">搜索编号</label>
          <span className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              id="filter-search"
              type="search"
              value={filters.search}
              onChange={(event) => onChange(setSearchFilter(filters, event.target.value))}
              placeholder="输入来源或电池编号"
              autoComplete="off"
              className="pl-8"
              aria-label="搜索编号"
            />
          </span>
        </div>
        <FilterChips filters={filters} onRemove={(id) => onRemoveChip(id)} />
        <p className="text-xs text-muted-foreground" role="status" aria-live="polite">
          当前筛选显示 {formatCount(filteredCount)} 块电池，共 {formatCount(rows.length)} 块去重电池。
        </p>
      </div>
    </Modal>
  )
}
