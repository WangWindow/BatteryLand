import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Input, Spin } from "antd"
import { ChevronDown, ChevronsDown, ChevronUp, Pause, Search } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { active, type LogSlice, type RunDetail } from "../../../contracts/http/runs"
import { request } from "../../api/http"
import { DownloadFile } from "../../ui/DownloadFile"
import { count, dateTime } from "../../ui/format"
import { stateNames } from "./queries"

export function Events({ run }: { run: RunDetail }) {
  const [search, setSearch] = useState("")
  const [filter, apply] = useState("")
  const [history, setHistory] = useState<number[]>([])
  const [paused, pause] = useState<LogSlice>()
  const list = useRef<HTMLOListElement>(null)
  const before = history.at(-1)
  const running = active(run.state)
  const latest = run.events.at(-1)?.sequence
  const targeted = !!before || !!filter
  const query = useQuery({
    queryKey: ["run-events", run.id, filter, before],
    enabled: targeted && !paused,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams()
      if (before) params.set("before", String(before))
      if (filter) params.set("q", filter)
      return request<LogSlice>(`runs/${run.id}/events?${params}`, { signal })
    },
    staleTime: before ? Infinity : 0,
    refetchInterval: running && !before ? 1800 : false,
  })
  const page = paused ?? (targeted ? query.data : run)
  const last = page?.events.at(-1)?.sequence
  const jump = () => {
    setHistory([])
    pause(undefined)
  }
  useEffect(() => {
    const timer = setTimeout(() => {
      if (filter !== search.trim()) {
        apply(search.trim())
        setHistory([])
        pause(undefined)
      }
    }, 250)
    return () => clearTimeout(timer)
  }, [filter, search])
  useEffect(() => {
    if (paused || !last || !list.current) return
    list.current.scrollTop = list.current.scrollHeight
  }, [last, paused])
  const freeze = () => {
    if (page && !before && !paused && running) pause({ events: page.events, older: page.older })
  }
  return (
    <section className="event-panel" aria-label="当前运行日志">
      <div className="run-row report-heading">
        <Input
          prefix={<Search size={14} />}
          style={{ width: 194 }}
          aria-label="搜索本次运行日志"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          maxLength={160}
          placeholder="搜索全部运行消息"
          allowClear
        />
        <Button
          size="small"
          icon={<ChevronUp size={13} />}
          disabled={!page?.older}
          onClick={() => {
            if (page?.older) {
              setHistory([...history, page.older])
              pause(undefined)
            }
          }}
        >
          更早
        </Button>
        <Button
          size="small"
          icon={<ChevronDown size={13} />}
          disabled={!before}
          onClick={() => setHistory(history.slice(0, -1))}
        >
          更新
        </Button>
        {paused || before ? (
          <Button size="small" icon={<ChevronsDown size={14} />} onClick={jump}>
            回到最新
          </Button>
        ) : (
          running && (
            <Button size="small" icon={<Pause size={13} />} onClick={freeze}>
              暂停跟随
            </Button>
          )
        )}
        {paused && <span className="context">{latest !== last && !filter ? "有新日志" : "已暂停跟随"}</span>}
        <span className="spacer" />
        <DownloadFile path={`runs/${run.id}/events/download`} name={`R${run.number}.jsonl`} label="导出完整日志" />
      </div>
      {targeted && query.error && (
        <Alert
          type="error"
          title={query.error.message}
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      )}
      {targeted && query.isLoading && <Spin size="small" />}
      {page && !page.events.length && <p className="context">{filter ? "没有匹配的运行消息" : "等待运行事件…"}</p>}
      <ol
        className="run-events"
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget
          if (el.scrollHeight - el.clientHeight - el.scrollTop > 28) freeze()
        }}
      >
        {page?.events.map((event) => (
          <li key={event.sequence}>
            <time>{dateTime(event.at)}</time>
            <span className={event.state === "failed" ? "negative" : event.state === "succeeded" ? "positive" : ""}>
              {stateNames[event.state]}
            </span>
            <div>{event.message}</div>
          </li>
        ))}
      </ol>
      <p className="context">
        已准备 {count(run.prepared)} 块电芯
        {run.environment.engine === "deeplatform"
          ? " · 由 deeplatform 直接读取"
          : ` · 复用特征 ${count(run.reused)} 块`}
        {page?.older && " · 每页最多 150 条，可向前翻阅"}
        {running && !paused && !before && " · 正在跟随最新日志"}
      </p>
    </section>
  )
}
