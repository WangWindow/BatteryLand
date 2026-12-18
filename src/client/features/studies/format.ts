import type { SampleGroup } from "../../../contracts/http/studies"

const labels: Record<string, string> = {
  cycle_duration_s: "循环时长 (s)",
  temperature_mean_C: "平均温度 (°C)",
  temperature_std_C: "温度标准差 (°C)",
  temperature_max_C: "最高温度 (°C)",
  internal_resistance_mean_ohm: "平均内阻 (Ω)",
  discharge_charge_capacity_ratio: "放电与充电容量比",
  charge_capacity_max_fraction_nominal: "最大充电容量 / 额定容量",
  discharge_capacity_max_fraction_nominal: "最大放电容量 / 额定容量",
}
const fields: Record<string, string> = {
  voltage: "电压",
  temperature: "温度",
  current_Crate: "倍率",
  charge_capacity_frac: "相对充电容量",
  discharge_capacity_frac: "相对放电容量",
  time: "时长",
  voltage_curve: "电压分位",
}
const stats: Record<string, string> = {
  min: "最小值",
  max: "最大值",
  mean: "均值",
  std: "标准差",
  p30: "P30",
  p70: "P70",
}

export function featureName(key: string) {
  const label = Object.hasOwn(labels, key) && labels[key]
  if (label) return label
  const found = /^(charge|discharge)_(.+)_(min|max|mean|std|p30|p70)$/.exec(key)
  if (!found?.[2] || !found[3]) return key
  const field = fields[found[2]],
    stat = stats[found[3]]
  if (!field || !stat) return key
  return `${found[1] === "charge" ? "充电" : "放电"} · ${field} ${stat}`
}
export function number(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "—"
  if (value === 0) return "0"
  return Math.abs(value) < 0.001
    ? value.toExponential(2)
    : value.toLocaleString("zh-CN", { maximumSignificantDigits: 5 })
}
export const percent = (value?: number | null) => (value == null ? "—" : `${(value * 100).toFixed(1)}%`)
export const groupLabels = (groups: SampleGroup[]) =>
  Object.fromEntries(groups.map((g) => [g.key, g.name])) as Record<string, string>
