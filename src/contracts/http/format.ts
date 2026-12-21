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

function filePart(name: string) {
  return name
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, "_")
    .replace(/\s+/gu, " ")
    .trim()
}

/** Windows 文件名不能含路径分隔符。保留实验名和本地提交时间，便于识别同名实验的导出。 */
export function downloadPrefix({ name, createdAt }: { name: string; createdAt: number }) {
  const part = filePart(name)
  const chars = Array.from(part)
  const label = chars.length > 48 ? `${chars.slice(0, 26).join("")}…${chars.slice(-21).join("")}` : part
  const when = dateTime(createdAt).replaceAll("/", "-").replaceAll(":", "").replace(" ", "_")
  return `${label || "BatteryLand"}-${when}`
}

export function artifactLabel(run: { id: string; name: string }, path: string) {
  return path
    .split("/")
    .map((part) => {
      if (part === `${run.id}.json`) return `${run.name}.json`
      try {
        const decoded = decodeURIComponent(part)
        return /[\p{Cc}\\/]/u.test(decoded) ? part : decoded
      } catch {
        return part
      }
    })
    .join("/")
}

/** Keep the extension and a readable suffix even with percent-encoded or multibyte names. */
export function artifactDownload(run: { id: string; name: string; createdAt: number }, path: string) {
  const prefix = downloadPrefix(run)
  const marker = `/${run.id}.json`
  const name = path.endsWith(marker) ? `${path.slice(0, -marker.length)}.json` : artifactLabel(run, path)
  const filename = filePart(name.replaceAll("/", "-"))
  const encoder = new TextEncoder()
  const suffix = encoder.encode(filename)
  const room = 255 - encoder.encode(`${prefix}-`).length
  if (suffix.length <= room) return `${prefix}-${filename}`
  let offset = suffix.length - room + 3
  while (((suffix[offset] ?? 0) & 0xc0) === 0x80) offset++
  return `${prefix}-…${new TextDecoder().decode(suffix.subarray(offset))}`
}
