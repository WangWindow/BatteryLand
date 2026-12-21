import type { Source } from "../../contracts/http/data"
import type { Gpu } from "../../contracts/http/devices"
import { type ModelInput, predictionRange } from "../../contracts/http/experiments"
import { dateTime } from "../../contracts/http/format"

export const compareNames = new Intl.Collator("zh-CN-u-co-pinyin", { numeric: true, sensitivity: "base" }).compare

const integer = new Intl.NumberFormat("zh-CN")
export function count(value: number) {
  return integer.format(value)
}

export function predictionLabel(config: ModelInput) {
  const { min, max } = predictionRange(config)
  return min === max ? `前 ${max} 圈 · 单次预测` : `观察长度 ${min}–${max} 圈 · ${max - min + 1} 次预测均值`
}

export function inputShape(config: ModelInput) {
  const channels = config.platform?.factory.channels?.length
  const window = `${config.early_cycles} 圈 × ${config.points_per_cycle} 点`
  return channels ? `${window} · ${channels} 通道` : window
}

const decimalFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2, minimumFractionDigits: 2 })
export function decimal(value: number | null | undefined) {
  return value == null ? "—" : decimalFormat.format(value)
}

export function signed(value: number | null) {
  if (value === null) return "—"
  const small = value !== 0 && Math.abs(value) < 0.005
  return `${value > 0 ? "+" : ""}${small ? value.toExponential(2) : decimal(value)}`
}

export function size(bytes: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"]
  const index = bytes > 0 ? Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024))) : 0
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 2)} ${units[index]}`
}

export function gpuMemory(gpu: Gpu) {
  const memory = (mib: number) => (mib / 1024).toFixed(1)
  const utilization = gpu.utilization === null ? "" : ` · 使用率 ${gpu.utilization}%`
  return `可用显存 ${memory(gpu.freeMiB)} / ${memory(gpu.totalMiB)} GiB${utilization}`
}

export { dateTime, downloadPrefix } from "../../contracts/http/format"

export function sourceLabel(item: Source, items: Source[]) {
  if (!items.some((other) => other.name === item.name && other.id !== item.id)) return item.name
  const origin = item.origin === "upload" ? "上传" : "目录"
  const same = items.filter(
    (other) => other.name === item.name && other.origin === item.origin && other.scannedAt === item.scannedAt,
  )
  return `${item.name} · ${origin} · ${dateTime(item.scannedAt)}${same.length > 1 ? `（${same.findIndex((s) => s.id === item.id) + 1}）` : ""}`
}

/** 只给自动生成的名称消歧。手工输入的名称仍由用户决定。 */
export function suggestedName(name: string, list: readonly { name: string }[]) {
  const used = new Set(list.map((item) => item.name.toLowerCase()))
  const base = name.trim().slice(0, 80).trimEnd()
  let result = base
  for (let n = 2; used.has(result.toLowerCase()); n++) {
    const suffix = `（${n}）`
    result = base.slice(0, 80 - suffix.length).trimEnd() + suffix
  }
  return result
}

export function copyName(name: string, list: readonly { name: string }[]) {
  const base = name.replace(/ · 副本(?: \d+|（\d+）)?$/u, "").slice(0, 72)
  return suggestedName(`${base} · 副本`, list)
}
