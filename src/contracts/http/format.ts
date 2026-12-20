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

/** Windows 文件名不能含路径分隔符。保留实验名和本地提交时间，便于识别同名实验的导出。 */
export function downloadPrefix({ name, createdAt }: { name: string; createdAt: number }) {
  const part = name
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, "_")
    .replace(/\s+/gu, " ")
    .trim()
  const chars = Array.from(part)
  const label = chars.length > 48 ? `${chars.slice(0, 26).join("")}…${chars.slice(-21).join("")}` : part
  const when = dateTime(createdAt).replaceAll("/", "-").replaceAll(":", "").replace(" ", "_")
  return `${label || "BatteryLand"}-${when}`
}
