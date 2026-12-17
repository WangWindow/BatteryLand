const integer = new Intl.NumberFormat("zh-CN")
export function count(value: number) {
  return integer.format(value)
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
