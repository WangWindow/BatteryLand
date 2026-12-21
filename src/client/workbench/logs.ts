import type { LogEntry } from "../../contracts/http/system"

export const levels = { info: "Info", warn: "Warn", error: "Error" } satisfies Record<LogEntry["level"], string>
export const scopes = { system: "服务", library: "数据", compute: "计算", operation: "操作" } satisfies Record<
  LogEntry["scope"],
  string
>

export function downloadLogs(rows: LogEntry[]) {
  const blob = new Blob(
    rows.map((entry) => `${JSON.stringify(entry)}\n`),
    { type: "application/x-ndjson" },
  )
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = `batteryland-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
