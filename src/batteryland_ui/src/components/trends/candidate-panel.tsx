import { Check, ChevronDown, Loader2, Plus, RefreshCw, Search } from "lucide-react"
import { useId, useMemo, useState } from "react"
import { SectionHeader } from "@/components/battery-detail/panel"
import { Empty, ErrorNotice, Loading } from "@/components/common"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { cn } from "@/lib/utils"
import {
  type CandidateFacet,
  type CandidateFilters,
  type Classification,
  candidateFacetOptions,
  candidateRateOptions,
  capacityText,
  displayName,
  EMPTY_FILTERS,
  type FacetOption,
  filterCandidates,
  formatNumber,
  hasCandidateFilters,
  type RateFacet,
} from "./model"

const FACETS: { facet: CandidateFacet; label: string; all: string }[] = [
  { facet: "source", label: "数据来源", all: "全部来源" },
  { facet: "cathode", label: "正极体系", all: "全部体系" },
  { facet: "formFactor", label: "电池形态", all: "全部形态" },
  { facet: "capacityBand", label: "容量档位", all: "全部档位" },
]

const PROTOCOL_FACETS: { facet: CandidateFacet; label: string; all: string }[] = [
  { facet: "chargeStage", label: "充电阶段数", all: "全部阶段数" },
  { facet: "chargeControl", label: "充电控制字段", all: "全部控制字段" },
  { facet: "dischargeStage", label: "放电阶段数", all: "全部阶段数" },
  { facet: "soc", label: "SOC 区间类型", all: "全部类型" },
]

const RATE_FACETS: { facet: RateFacet; label: string; all: string }[] = [
  { facet: "chargeRate", label: "单阶段充电倍率", all: "全部倍率" },
  { facet: "dischargeRate", label: "单阶段放电倍率", all: "全部倍率" },
]

function SelectFilter({
  label,
  value,
  all,
  options,
  onChange,
}: {
  label: string
  value: string
  all: string
  options: FacetOption[]
  onChange: (value: string) => void
}) {
  const id = useId()
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      <NativeSelect
        id={id}
        className="w-full"
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <NativeSelectOption value="">{all}</NativeSelectOption>
        {options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  )
}

export function CandidatePanel({
  rows,
  skippedDuplicates,
  loading,
  error,
  selectedIds,
  disabled,
  full,
  onAdd,
  onRefresh,
  refreshing,
}: {
  rows: Classification[]
  skippedDuplicates: number
  loading: boolean
  error: unknown
  selectedIds: Set<string>
  disabled: boolean
  full: boolean
  onAdd: (row: Classification) => void
  onRefresh: () => void
  refreshing: boolean
}) {
  const [filters, setFilters] = useState<CandidateFilters>(EMPTY_FILTERS)
  const [protocolOpen, setProtocolOpen] = useState(false)
  const searchId = useId()
  const matches = useMemo(() => filterCandidates(rows, filters), [rows, filters])
  const listKey = useMemo(() => Object.values(filters).join("\u0000"), [filters])
  const facetOptions = useMemo(() => {
    const result = {} as Record<CandidateFacet, FacetOption[]>
    for (const facet of [...FACETS, ...PROTOCOL_FACETS]) {
      result[facet.facet] = candidateFacetOptions(rows, facet.facet).map((value) => ({
        value,
        label: value,
      }))
    }
    for (const facet of RATE_FACETS) {
      result[facet.facet] = candidateRateOptions(rows, facet.facet)
    }
    return result
  }, [rows])
  const protocolFilters = (
    [
      "chargeStage",
      "chargeControl",
      "dischargeStage",
      "soc",
      "chargeRate",
      "dischargeRate",
    ] as CandidateFacet[]
  ).filter((facet) => filters[facet]).length
  const filtering = hasCandidateFilters(filters)

  function set(facet: keyof CandidateFilters, value: string) {
    setFilters((current) => ({ ...current, [facet]: value }))
  }

  return (
    <section className="rounded-lg border border-border bg-card" aria-labelledby="candidate-title">
      <div className="border-b border-border px-4 py-3">
        <SectionHeader
          id="candidate-title"
          title="选择电池"
          description="按电池属性和原始测试条件筛选，可跨来源添加。"
          actions={
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label="刷新候选列表"
              title="刷新候选列表"
              disabled={refreshing}
              onClick={onRefresh}
            >
              {refreshing ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw aria-hidden="true" />
              )}
            </Button>
          }
        />
      </div>

      {loading ? (
        <Loading label="正在读取电池目录" />
      ) : !rows.length && error ? (
        <div className="px-4 pb-4">
          <ErrorNotice error={error} />
        </div>
      ) : !rows.length ? (
        <div className="p-4">
          <Empty title="还没有可对比的电池">
            <p className="text-sm text-muted-foreground">完成分析索引后，已建立分析的电池会出现在这里。</p>
          </Empty>
        </div>
      ) : (
        <div className="flex flex-col gap-3 p-4">
          {error ? <ErrorNotice error={error} /> : null}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {FACETS.map((facet) => (
              <SelectFilter
                key={facet.facet}
                label={facet.label}
                all={facet.all}
                value={filters[facet.facet]}
                options={facetOptions[facet.facet]}
                onChange={(value) => set(facet.facet, value)}
              />
            ))}
            <label className="flex min-w-0 flex-col gap-1.5 sm:col-span-2 lg:col-span-2" htmlFor={searchId}>
              <span className="text-xs text-muted-foreground">搜索编号</span>
              <span className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  id={searchId}
                  type="search"
                  className="pl-8"
                  aria-label="搜索编号"
                  placeholder="输入编号或来源"
                  autoComplete="off"
                  value={filters.query}
                  onChange={(event) => set("query", event.target.value)}
                />
              </span>
            </label>
          </div>

          <div className="flex flex-wrap items-start justify-between gap-2">
            <Collapsible open={protocolOpen} onOpenChange={setProtocolOpen}>
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="sm" className="group -ml-2 text-muted-foreground">
                  <ChevronDown
                    className="transition-transform group-data-[state=open]:rotate-180"
                    aria-hidden="true"
                  />
                  按测试条件筛选
                  {protocolFilters > 0 && (
                    <Badge variant="secondary" className="ml-1 h-4 px-1.5 text-[10px]">
                      {protocolFilters}
                    </Badge>
                  )}
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="grid gap-3 pt-3 pb-1 sm:grid-cols-2 lg:grid-cols-3">
                  {PROTOCOL_FACETS.map((facet) => (
                    <SelectFilter
                      key={facet.facet}
                      label={facet.label}
                      all={facet.all}
                      value={filters[facet.facet]}
                      options={facetOptions[facet.facet]}
                      onChange={(value) => set(facet.facet, value)}
                    />
                  ))}
                  {RATE_FACETS.map((facet) => (
                    <SelectFilter
                      key={facet.facet}
                      label={facet.label}
                      all={facet.all}
                      value={filters[facet.facet]}
                      options={facetOptions[facet.facet]}
                      onChange={(value) => set(facet.facet, value)}
                    />
                  ))}
                </div>
              </CollapsibleContent>
            </Collapsible>
            {filtering && (
              <Button variant="ghost" size="sm" onClick={() => setFilters(EMPTY_FILTERS)}>
                清空筛选
              </Button>
            )}
          </div>

          <p className="text-xs text-muted-foreground">
            筛选结果 {formatNumber(matches.length, 0)} / {formatNumber(rows.length, 0)} 块电池
            {skippedDuplicates > 0 && ` · 已跳过 ${formatNumber(skippedDuplicates, 0)} 个重复文件`}
          </p>

          {matches.length ? (
            <ul
              key={listKey}
              className="max-h-80 overflow-y-auto rounded-lg border border-border"
              aria-label="可添加的电池"
            >
              {matches.map((row) => {
                const added = selectedIds.has(row.battery_id)
                return (
                  <li
                    key={row.battery_id}
                    className="flex items-center gap-3 border-b border-border px-3 py-2 last:border-b-0"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium" title={row.file_name}>
                        {row.source_name} / {displayName(row.file_name)}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {row.categories.cathode} · {row.categories.form_factor} ·{" "}
                        {capacityText(row.nominal_capacity_ah)} · {formatNumber(row.cycle_count, 0)} 个详细
                        cycle
                      </p>
                    </div>
                    <Button
                      variant={added ? "ghost" : "outline"}
                      size="icon-sm"
                      className={cn("shrink-0", added && "text-success")}
                      disabled={added || disabled || full}
                      aria-label={
                        added
                          ? `已添加 ${row.source_name} / ${displayName(row.file_name)}`
                          : `添加 ${row.source_name} / ${displayName(row.file_name)}`
                      }
                      title={added ? "已添加" : full ? "最多选择 200 块电池" : "添加"}
                      onClick={() => onAdd(row)}
                    >
                      {added ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />}
                    </Button>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="rounded-lg border border-dashed border-border px-3 py-8 text-center text-sm text-muted-foreground">
              没有符合条件的电池。
            </p>
          )}
        </div>
      )}
    </section>
  )
}
