import { useQuery } from "@tanstack/react-query"
import { Button, Select } from "antd"
import { Download, History, RefreshCw } from "lucide-react"
import { Suspense, useEffect, useRef, useState } from "react"
import type { LogEntry } from "../../contracts/http/system"
import { request } from "../api/http"
import { feature } from "../ui/feature"
import { dateTime } from "../ui/format"
import { downloadLogs, levels, scopes } from "./logs"
import { openSettings } from "./settingsLocation"

const LogHistory = feature(() => import("./LogHistory"))

export function LogPanel({ onRun }: { onRun: (id: string) => void }) {
  const logs = useQuery({
    queryKey: ["logs"],
    queryFn: ({ signal }) => request<LogEntry[]>("logs", { signal }),
    refetchInterval: 3000,
    staleTime: 0,
  })
  const [history, setHistory] = useState(false)
  const [filter, setFilter] = useState("all")
  const [follow, setFollow] = useState(true)
  const view = useRef<HTMLDivElement>(null)
  const rows = (logs.data ?? []).filter((row) => filter === "all" || row.level === filter)
  const latest = rows.at(-1)?.at
  useEffect(() => {
    if (follow && view.current && latest) view.current.scrollTop = view.current.scrollHeight
  }, [latest, follow])
  return (
    <>
      <div className="panel-actions">
        <Button type="link" size="small" onClick={() => openSettings("logs")}>
          操作日志
        </Button>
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
          onClick={() => downloadLogs(rows)}
          disabled={!rows.length}
        />
        <Button
          type="text"
          size="small"
          icon={<History size={14} />}
          title="查看历史并检索日志"
          aria-label="日志历史"
          onClick={() => setHistory(true)}
        >
          <span className="desktop">历史</span>
        </Button>
      </div>
      <div
        className="log-rows"
        ref={view}
        onScroll={(e) => {
          const box = e.currentTarget
          setFollow(box.scrollHeight - box.scrollTop - box.clientHeight < 12)
        }}
      >
        {logs.data?.some((entry) => entry.memoryOnly) && (
          <div className="log-warning caution" role="status">
            有日志未写入磁盘，请检查持久目录的空间和权限，及时导出记录。
          </div>
        )}
        {logs.error && <p className="negative">{logs.error.message}</p>}
        {!rows.length && !logs.error && <span className="context">没有符合条件的日志</span>}
        {rows.map((entry) => (
          <div className="log-row" key={entry.id}>
            <time>{dateTime(entry.at)}</time>
            <span className={entry.level}>{levels[entry.level]}</span>
            <span>{scopes[entry.scope]}</span>
            <span>
              {entry.memoryOnly && <strong className="caution">仅内存 · </strong>}
              {entry.message}
            </span>
          </div>
        ))}
      </div>
      {history && (
        <Suspense fallback={null}>
          <LogHistory onRun={onRun} initial={filter} onClose={() => setHistory(false)} />
        </Suspense>
      )}
    </>
  )
}
