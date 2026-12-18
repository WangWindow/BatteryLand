import type { Gpu } from "../../contracts/http/devices"

const integer = new Intl.NumberFormat("zh-CN")
export function count(value: number) {
  return integer.format(value)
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

const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
})
export function dateTime(time: number) {
  return dateFormat.format(time)
}

export function gpuMemory(gpu: Gpu) {
  const memory = (mib: number) => (mib / 1024).toFixed(1)
  const utilization = gpu.utilization === null ? "" : ` · 使用率 ${gpu.utilization}%`
  return `可用显存 ${memory(gpu.freeMiB)} / ${memory(gpu.totalMiB)} GiB${utilization}`
}
