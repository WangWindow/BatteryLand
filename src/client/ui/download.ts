/** Local exports contain user-supplied names. Avoid spreadsheet formula evaluation. */
function field(value: unknown) {
  if (value == null) return ""
  if (typeof value === "number") return String(value)
  let text = typeof value === "string" ? value : JSON.stringify(value)
  if (/^[\s\uFEFF]*[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replaceAll('"', '""')}"`
}

export function csv(rows: Record<string, unknown>[]) {
  const columns = Object.keys(rows[0] ?? {})
  return (
    "\uFEFF" +
    [columns.map(field).join(","), ...rows.map((row) => columns.map((k) => field(row[k])).join(","))].join("\r\n") +
    "\r\n"
  )
}

export function download(name: string, data: BlobPart, mime = "application/json") {
  const url = URL.createObjectURL(new Blob([data], { type: `${mime};charset=utf-8` }))
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
