import type { QualityRule } from "../../../contracts/compute/signals"
import { type CapacityBand, lifeRanges, type TemperatureBand } from "../../../contracts/http/catalog"
import { defaultQuery, type FileQuery } from "../../../contracts/http/data"
import { count } from "../../ui/format"

/** Paging and sort order never change the set of files to analyze. */
export function hasFileFilters(query: FileQuery, base = defaultQuery) {
  const { page, sort, order, ...fields } = query
  return Object.entries(fields).some(([name, value]) => base[name as keyof FileQuery] !== value)
}

export const capacityLabels = {
  sub1: "< 1 Ah",
  "1to5": "[1, 5) Ah",
  "5to20": "[5, 20) Ah",
  "20to100": "[20, 100) Ah",
  over100: "≥ 100 Ah",
  unknown: "容量未知",
} satisfies Record<CapacityBand, string>

export const lifeLabels = Object.fromEntries(
  lifeRanges.map(({ band, min, max }) => [band, max === null ? `≥ ${count(min)}` : `${count(min)}–${count(max)}`]),
)

export const temperatureLabels = {
  sub0: "< 0 °C",
  "0to15": "[0, 15) °C",
  "15to30": "[15, 30) °C",
  "30to45": "[30, 45) °C",
  over45: "≥ 45 °C",
  unknown: "没有温度记录",
} satisfies Record<TemperatureBand, string>

export const issueLabels = {
  missingNumber: "缺少循环号",
  cycleOrder: "循环号重复或倒退",
  empty: "没有有效信号",
  missingChannel: "关键通道缺失",
  gaps: "关键通道存在缺测",
  timeOrder: "循环内时间倒退",
  nonPositiveVoltage: "电压出现非正值",
  noDischarge: "放电容量无正值",
} satisfies Record<QualityRule, string>

export const reviewLabels = {
  all: "全部索引状态",
  pending: "待建索引",
  incomplete: "待建立或失败",
  failed: "读取失败",
  ready: "已建索引",
  issues: "信号待复核",
  clear: "未发现问题",
  copies: "内容相同",
  identity: "电芯编号重复",
  conflicting: "副本标签冲突",
  libraryCopies: "全库内容相同",
  libraryConflicts: "全库标签冲突",
} satisfies Record<NonNullable<FileQuery["review"]>, string>

export function choices(items: Record<string, string>) {
  return Object.entries(items).map(([value, label]) => ({ value, label }))
}
/** The API keeps the ordered JSON array as an exact, reusable filter value. */
export function protocolLabel(value: string) {
  try {
    const rates: unknown = JSON.parse(value)
    if (Array.isArray(rates) && rates.length && rates.every(Number.isFinite)) return `${rates.join(" → ")} C`
  } catch {
    return "格式无效"
  }
  return "未记录"
}

export const filterLabels = {
  all: "全部文件",
  matched: "有效 EOL",
  unmatched: "标签未匹配",
  invalid: "标签值无效",
  duplicates: "跨组同名",
  sharedNames: "跨源同名",
  selected: "已选文件",
} satisfies Record<FileQuery["filter"], string>
/** Describe a link from the overview or a saved dataset without hiding its scope. */
export function scopeTitle(query: FileQuery) {
  const units = [
    ["最小容量", query.minAh, "Ah"],
    ["最大容量", query.maxAh, "Ah"],
    ["最低温度", query.minTemp, "°C"],
    ["最高温度", query.maxTemp, "°C"],
    ["充电", query.chargeRate, "C"],
    ["放电", query.dischargeRate, "C"],
  ]
  return [
    query.search && `搜索 “${query.search}”`,
    query.filter !== "all" && filterLabels[query.filter],
    query.review && query.review !== "all" && reviewLabels[query.review],
    query.material,
    query.cathode,
    query.form,
    query.life && `EOL ${lifeLabels[query.life]} 圈`,
    query.peak && temperatureLabels[query.peak],
    query.capacity && capacityLabels[query.capacity],
    query.chargeProtocol && `充电 ${protocolLabel(query.chargeProtocol)}`,
    query.dischargeProtocol && `放电 ${protocolLabel(query.dischargeProtocol)}`,
    query.issue && issueLabels[query.issue],
    query.relatedTo && "关联文件",
    ...units.map(([key, value, unit]) => value && `${key} ${value} ${unit}`),
  ]
    .filter(Boolean)
    .join(" · ")
}
