import type { Schema } from "@/api/types"

/** Rows returned by `/batteries/classifications`, one per analyzed battery file. */
export type ClassificationRow = Schema["ClassificationItem"]

export type FlowDimensionKey =
  | "source"
  | "cathode"
  | "anode"
  | "form_factor"
  | "capacity_band"
  | "charge_protocol"
  | "charge_control_kind"
  | "discharge_protocol"
  | "soc"

export type SortKey = "source" | "eol-asc" | "eol-desc" | "cycles-desc"

/** Dimensions offered by the composition chart, in the legacy order. */
export const FLOW_DIMENSIONS: { key: FlowDimensionKey; label: string }[] = [
  { key: "source", label: "数据来源" },
  { key: "cathode", label: "正极体系" },
  { key: "anode", label: "负极材料" },
  { key: "form_factor", label: "电池形态" },
  { key: "capacity_band", label: "容量档位" },
  { key: "charge_protocol", label: "充电阶段数" },
  { key: "charge_control_kind", label: "充电控制方式" },
  { key: "discharge_protocol", label: "放电阶段数" },
  { key: "soc", label: "SOC 区间类型" },
]

export const FLOW_PRESETS: { material: FlowDimensionKey[]; condition: FlowDimensionKey[] } = {
  material: ["source", "cathode", "anode", "form_factor", "capacity_band"],
  condition: ["source", "charge_protocol", "charge_control_kind", "discharge_protocol", "soc"],
}

export const DIMENSION_LABELS = new Map(FLOW_DIMENSIONS.map((item) => [item.key, item.label]))

/** Legacy option order; values that are not listed sort after the known ones. */
const CATEGORY_ORDER: Partial<Record<FlowDimensionKey, string[]>> = {
  capacity_band: ["<0.5 Ah", "0.5～<1.5 Ah", "1.5～<3 Ah", "3～<10 Ah", "≥10 Ah", "未提供", "其他/待核对"],
  charge_protocol: ["1 阶段", "2 阶段", "3 阶段", "4 阶段", "未提供", "其他/待核对"],
  discharge_protocol: ["1 阶段", "2 阶段", "3 阶段", "4 阶段", "未提供", "其他/待核对"],
  charge_control_kind: [
    "倍率",
    "电流",
    "电压",
    "功率",
    "混合控制",
    "未识别数值控制",
    "未提供",
    "其他/待核对",
  ],
  soc: ["0～100%", "20～80%", "其他固定区间", "百分制待核对", "未提供", "其他/待核对"],
}

export const PAGE_SIZE = 30
const HISTORY_LIMIT = 30

export type Filters = {
  fields: Partial<Record<FlowDimensionKey, string>>
  label: "" | "with" | "without" | "beyond"
  search: string
}

export const EMPTY_FILTERS: Filters = { fields: {}, label: "", search: "" }

export const LABEL_OPTIONS = [
  { value: "", label: "全部电池" },
  { value: "with", label: "有标签" },
  { value: "without", label: "无标签" },
  { value: "beyond", label: "标签超出详细曲线" },
] as const

export const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "source", label: "按来源与编号" },
  { value: "eol-asc", label: "寿命标签从小到大" },
  { value: "eol-desc", label: "寿命标签从大到小" },
  { value: "cycles-desc", label: "详细记录从多到少" },
]

export function categoryValue(cell: ClassificationRow, key: FlowDimensionKey): string {
  if (key === "source") return cell.source_name
  return cell.categories[key]
}

export function baseFileName(name: string): string {
  return name.replace(/\.pkl(?:\.xz)?$/i, "")
}

export function formatCount(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString("zh-CN", { maximumFractionDigits: 0 })
    : "—"
}

export function formatLabel(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString("zh-CN", { maximumFractionDigits: 1 })
    : "无标签"
}

export function formatCapacity(value: unknown): string {
  if (value == null || value === "") return "未提供"
  const number = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(number)) return "待核对"
  return number.toLocaleString("zh-CN", { maximumFractionDigits: 3 })
}

/** Keep one row per file digest; duplicates never contribute to counts or charts. */
export function uniqueCells(rows: ClassificationRow[]): ClassificationRow[] {
  const seen = new Set<string>()
  const unique: ClassificationRow[] = []
  for (const row of rows) {
    if (row.is_duplicate) continue
    const digest = row.content_sha256 || row.battery_id
    if (seen.has(digest)) continue
    seen.add(digest)
    unique.push(row)
  }
  return unique
}

/** Distinct values of one dimension in the legacy option order. */
export function optionValues(cells: ClassificationRow[], key: FlowDimensionKey): string[] {
  const values = [...new Set(cells.map((cell) => categoryValue(cell, key)))]
  const order = CATEGORY_ORDER[key]
  const rank = new Map((order ?? []).map((value, index) => [value, index]))
  return values.sort((left, right) => {
    const leftRank = rank.get(left)
    const rightRank = rank.get(right)
    if (leftRank != null || rightRank != null) {
      const delta = (leftRank ?? 1000) - (rightRank ?? 1000)
      if (delta) return delta
    }
    return left.localeCompare(right, "zh-CN")
  })
}

export function matchesFilters(cell: ClassificationRow, filters: Filters): boolean {
  for (const [key, value] of Object.entries(filters.fields) as [FlowDimensionKey, string][]) {
    if (value && categoryValue(cell, key) !== value) return false
  }
  if (filters.label === "with" && cell.label == null) return false
  if (filters.label === "without" && cell.label != null) return false
  if (filters.label === "beyond" && !cell.label_beyond_detail) return false
  const search = filters.search.trim().toLocaleLowerCase()
  return !search || `${cell.source_name} ${cell.file_name}`.toLocaleLowerCase().includes(search)
}

export function filterCells(cells: ClassificationRow[], filters: Filters): ClassificationRow[] {
  return cells.filter((cell) => matchesFilters(cell, filters))
}

export function hasFilters(filters: Filters): boolean {
  return (
    Object.values(filters.fields).some(Boolean) || Boolean(filters.label) || Boolean(filters.search.trim())
  )
}

export function sameFilters(left: Filters, right: Filters): boolean {
  return (
    left.label === right.label &&
    left.search === right.search &&
    FLOW_DIMENSIONS.every(({ key }) => (left.fields[key] ?? "") === (right.fields[key] ?? ""))
  )
}

export function setFieldFilter(filters: Filters, key: FlowDimensionKey, value: string): Filters {
  const fields = { ...filters.fields }
  if (value) fields[key] = value
  else delete fields[key]
  return { ...filters, fields }
}

export function applyFieldFilters(filters: Filters, entries: [FlowDimensionKey, string][]): Filters {
  return entries.reduce((next, [key, value]) => setFieldFilter(next, key, value), filters)
}

export function setLabelFilter(filters: Filters, label: Filters["label"]): Filters {
  return { ...filters, label }
}

export function setSearchFilter(filters: Filters, search: string): Filters {
  return { ...filters, search }
}

export type CartItem = {
  batteryId: string
  sourceName: string
  fileName: string
}

export type FilterChip = {
  id: FlowDimensionKey | "label" | "search"
  label: string
  value: string
  display: string
}

export function filterChips(filters: Filters): FilterChip[] {
  const chips: FilterChip[] = []
  for (const { key, label } of FLOW_DIMENSIONS) {
    const value = filters.fields[key]
    if (value) chips.push({ id: key, label, value, display: value })
  }
  if (filters.label) {
    const option = LABEL_OPTIONS.find((item) => item.value === filters.label)
    chips.push({
      id: "label",
      label: "寿命标签",
      value: filters.label,
      display: option?.label ?? filters.label,
    })
  }
  const search = filters.search.trim()
  if (search) chips.push({ id: "search", label: "搜索编号", value: search, display: search })
  return chips
}

export function removeFilter(filters: Filters, id: FilterChip["id"]): Filters {
  if (id === "label") return setLabelFilter(filters, "")
  if (id === "search") return setSearchFilter(filters, "")
  return setFieldFilter(filters, id, "")
}

export type SummaryCounts = {
  cells: number
  sources: number
  labeled: number
  beyond: number
}

export function summarizeCells(cells: ClassificationRow[]): SummaryCounts {
  return {
    cells: cells.length,
    sources: new Set(cells.map((cell) => cell.source_name)).size,
    labeled: cells.filter((cell) => cell.label != null).length,
    beyond: cells.filter((cell) => cell.label_beyond_detail).length,
  }
}

function compareNames(left: ClassificationRow, right: ClassificationRow): number {
  return (
    left.source_name.localeCompare(right.source_name, "zh-CN") ||
    left.file_name.localeCompare(right.file_name, "zh-CN", { numeric: true })
  )
}

export function sortCells(cells: ClassificationRow[], sort: SortKey): ClassificationRow[] {
  return [...cells].sort((left, right) => {
    if (sort === "eol-asc" || sort === "eol-desc") {
      if (left.label == null && right.label == null) return compareNames(left, right)
      if (left.label == null) return 1
      if (right.label == null) return -1
      const delta = sort === "eol-asc" ? left.label - right.label : right.label - left.label
      if (delta) return delta
      return compareNames(left, right)
    }
    if (sort === "cycles-desc" && left.cycle_count !== right.cycle_count) {
      return right.cycle_count - left.cycle_count
    }
    return compareNames(left, right)
  })
}

type CsvColumn =
  | "source_name"
  | "file_name"
  | "cathode"
  | "anode"
  | "form_factor"
  | "nominal"
  | "capacity_band"
  | "charge_protocol"
  | "charge_control_kind"
  | "discharge_protocol"
  | "soc"
  | "cycle_count"
  | "cycle_max"
  | "label"
  | "beyond"

const CSV_COLUMNS: [CsvColumn, string][] = [
  ["source_name", "数据来源"],
  ["file_name", "电池编号"],
  ["cathode", "正极体系"],
  ["anode", "负极材料"],
  ["form_factor", "电池形态"],
  ["nominal", "标称容量_Ah"],
  ["capacity_band", "容量档位"],
  ["charge_protocol", "充电阶段数"],
  ["charge_control_kind", "充电控制方式"],
  ["discharge_protocol", "放电阶段数"],
  ["soc", "SOC区间类型"],
  ["cycle_count", "详细cycle数"],
  ["cycle_max", "末个详细cycle"],
  ["label", "原有寿命标签_cycle"],
  ["beyond", "标签超出详细曲线"],
]

function csvValue(value: unknown): string {
  let text = value == null ? "" : String(value)
  if (typeof value === "string" && /^[\s]*[=+\-@]/.test(text)) text = `'${text}`
  return `"${text.replaceAll('"', '""')}"`
}

function csvCell(cell: ClassificationRow, column: CsvColumn): unknown {
  if (column === "nominal") return cell.nominal_capacity_ah
  if (column === "beyond") return cell.label_beyond_detail ? "是" : "否"
  if (
    column === "cathode" ||
    column === "anode" ||
    column === "form_factor" ||
    column === "capacity_band" ||
    column === "charge_protocol" ||
    column === "charge_control_kind" ||
    column === "discharge_protocol" ||
    column === "soc"
  ) {
    return cell.categories[column]
  }
  return cell[column]
}

/** The catalog export keeps the legacy BOM, CRLF rows and formula-injection guard. */
export function catalogCsv(cells: ClassificationRow[]): string {
  const rows = [CSV_COLUMNS.map(([, title]) => csvValue(title)).join(",")]
  for (const cell of cells) {
    rows.push(CSV_COLUMNS.map(([column]) => csvValue(csvCell(cell, column))).join(","))
  }
  return `\ufeff${rows.join("\r\n")}\r\n`
}

export function pushHistory(history: Filters[], current: Filters): Filters[] {
  return [...history.slice(-(HISTORY_LIMIT - 1)), current]
}

export type SankeyNode = {
  name: string
  displayName: string
  dimension: FlowDimensionKey
  value: number
  depth: number
}

export type SankeyLink = {
  source: string
  target: string
  value: number
  left: { dimension: FlowDimensionKey; value: string }
  right: { dimension: FlowDimensionKey; value: string }
}

export type SankeyGraph = {
  nodes: SankeyNode[]
  links: SankeyLink[]
  groups: { key: FlowDimensionKey; values: [string, number][] }[]
}

export function sankeyNodeName(key: FlowDimensionKey, value: string): string {
  return `${key}\u0000${value}`
}

/**
 * Aggregate unique batteries into a layered graph. Each dimension value is a
 * node per column, and links only describe adjacent pairs.
 */
export function buildSankey(cells: ClassificationRow[], dimensions: FlowDimensionKey[]): SankeyGraph {
  const unique = uniqueCells(cells)
  const groups = dimensions.map((key) => {
    const counts = new Map<string, number>()
    for (const cell of unique) {
      const value = categoryValue(cell, key)
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
    const values = [...counts].sort(
      (left, right) => right[1] - left[1] || left[0].localeCompare(right[0], "zh-CN"),
    )
    return { key, values }
  })

  const nodes: SankeyNode[] = groups.flatMap((group, depth) =>
    group.values.map(([value, count]) => ({
      name: sankeyNodeName(group.key, value),
      displayName: value,
      dimension: group.key,
      value: count,
      depth,
    })),
  )

  const links: SankeyLink[] = []
  for (let index = 0; index < dimensions.length - 1; index++) {
    const leftKey = dimensions[index]
    const rightKey = dimensions[index + 1]
    const counts = new Map<string, { left: string; right: string; count: number }>()
    for (const cell of unique) {
      const left = categoryValue(cell, leftKey)
      const right = categoryValue(cell, rightKey)
      const pair = `${left}\u0000${right}`
      const entry = counts.get(pair) ?? { left, right, count: 0 }
      entry.count += 1
      counts.set(pair, entry)
    }
    for (const entry of counts.values()) {
      links.push({
        source: sankeyNodeName(leftKey, entry.left),
        target: sankeyNodeName(rightKey, entry.right),
        value: entry.count,
        left: { dimension: leftKey, value: entry.left },
        right: { dimension: rightKey, value: entry.right },
      })
    }
  }

  return { nodes, links, groups }
}

export function sourceOfNode(node: SankeyNode): [FlowDimensionKey, string] {
  return [node.dimension, node.displayName]
}
