import { useQuery } from "@tanstack/react-query"
import { Button, Select } from "antd"
import { ChevronDown, Download, RefreshCw } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import type { LogEntry } from "../../contracts/http/system"
import { request } from "../api/http"
import { dateTime } from "../ui/format"

const levels = { info: "信息", warn: "警告", error: "错误" }
const scopes = { system: "服务", library: "数据" }

export function LogPanel({ onClose }: { onClose: () => void }) {
  const logs = useQuery({
    queryKey: ["logs"],
    queryFn: ({ signal }) => request<LogEntry[]>("logs", { signal }),
    refetchInterval: 3000,
    staleTime: 0,
  })
  const [filter, setFilter] = useState("all")
  const [follow, setFollow] = useState(true)
  const view = useRef<HTMLDivElement>(null)
  const rows = (logs.data ?? []).filter((row) => filter === "all" || row.level === filter)
  const latest = rows.at(-1)?.at
  useEffect(() => {
    if (follow && view.current && latest) view.current.scrollTop = view.current.scrollHeight
  }, [latest, follow])
  const download = () => {
    const blob = new Blob(
      rows.map((entry) => `${JSON.stringify(entry)}\n`),
      { type: "application/x-ndjson" },
    )
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = "batteryland-system.jsonl"
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <section className="log-panel" aria-label="系统日志">
      <header>
        <h2>系统日志</h2>
        <span className="context desktop">最近 {rows.length} 条</span>
        <div className="spacer" />
        {!follow && (
          <button type="button" className="link" onClick={() => setFollow(true)}>
            跟随末尾
          </button>
        )}
        <Select
          size="small"
          aria-label="日志级别"
          value={filter}
          onChange={(value) => {
            setFilter(value)
            setFollow(true)
          }}
          options={[
            { value: "all", label: "全部级别" },
            ...Object.entries(levels).map(([value, label]) => ({ value, label })),
          ]}
        />
        <Button
          type="text"
          size="small"
          aria-label="刷新日志"
          title="刷新日志"
          icon={<RefreshCw size={13} />}
          onClick={() => void logs.refetch()}
        />
        <Button
          type="text"
          size="small"
          aria-label="导出当前日志"
          title="导出当前日志"
          icon={<Download size={14} />}
          onClick={download}
          disabled={!rows.length}
        />
        <Button
          type="text"
          size="small"
          aria-label="收起日志"
          title="收起日志"
          icon={<ChevronDown size={15} />}
          onClick={onClose}
        />
      </header>
      <div
        className="log-rows"
        ref={view}
        onScroll={(e) => {
          const box = e.currentTarget
          setFollow(box.scrollHeight - box.scrollTop - box.clientHeight < 12)
        }}
      >
        {logs.error && <p className="negative">{logs.error.message}</p>}
        {!rows.length && !logs.error && <span className="context">没有符合条件的日志</span>}
        {rows.map((entry) => (
          <div className="log-row" key={entry.id}>
            <time>{dateTime(entry.at)}</time>
            <span className={entry.level}>{levels[entry.level]}</span>
            <span>{scopes[entry.scope]}</span>
            <span>{entry.message}</span>
          </div>
        ))}
      </div>
    </section>
  )
}
