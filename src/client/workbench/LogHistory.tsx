import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Drawer, Input, Segmented, Select, Space, Table } from "antd"
import { Download, RefreshCw, Search } from "lucide-react"
import { useEffect, useState } from "react"
import type { LogHistory as Archive, EventHistory, LogEntry, RunLog } from "../../contracts/http/system"
import { operationNames } from "../../contracts/http/system"
import { request } from "../api/http"
import { experimentsQuery } from "../features/experiments/queries"
import { stateNames } from "../features/runs/queries"
import { count, dateTime } from "../ui/format"
import { downloadLogs, levels, scopes } from "./logs"

function options(labels: Record<string, string>, all: string) {
  return [{ value: "all", label: all }, ...Object.entries(labels).map(([value, label]) => ({ value, label }))]
}

function useEventQuery(input: string, enabled: boolean) {
  const [search, setSearch] = useState(input)
  useEffect(() => {
    const timer = setTimeout(() => setSearch(input), 200)
    return () => clearTimeout(timer)
  }, [input])
  const pending = input !== search
  const query = useQuery({
    queryKey: ["log-events", search],
    queryFn: ({ signal }) => request<EventHistory>(`logs/events?${search}`, { signal }),
    enabled: enabled && !pending,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  return { query, pending }
}

interface Props {
  initial: string
  inline?: boolean
  onClose: () => void
  onRun: (id: string) => void
}

export default function LogHistory({ initial, onClose, onRun, inline = false }: Props) {
  const [mode, setMode] = useState(inline ? "操作记录" : "系统日志")
  const operations = mode === "操作记录"
  const [action, setAction] = useState("all")
  const events = mode === "运行事件"
  const history = useQuery({
    queryKey: ["history"],
    queryFn: ({ signal }) => request<Archive>("logs/history", { signal }),
    gcTime: 0,
    enabled: !events,
    refetchOnWindowFocus: false,
  })
  const experiments = useQuery({ ...experimentsQuery, enabled: events })
  const [scope, setScope] = useState("all")
  const [experiment, setExperiment] = useState("")
  const [run, setRun] = useState("")
  const [level, setLevel] = useState(initial)
  const [text, setText] = useState("")
  const [from, setFrom] = useState("")
  const [until, setUntil] = useState("")
  const [page, setPage] = useState(1)
  const search = text.toLowerCase().trim()
  const start = from ? new Date(from).getTime() : 0
  const end = until ? new Date(until).getTime() + 60000 : Infinity
  const dateError = !(start >= 0 && start < end)
  const runError = events && !!run.trim() && !/^R?[1-9]\d{0,11}$/i.test(run.trim())
  const params = new URLSearchParams()
  if (experiment) params.set("experiment", experiment)
  if (run.trim()) params.set("run", run.trim().replace(/^R/i, ""))
  if (level !== "all") params.set("level", level)
  if (search) params.set("q", text.trim())
  if (from) params.set("from", String(start))
  if (until) params.set("until", String(end))
  const { query, pending } = useEventQuery(params.toString(), events && !dateError && !runError)
  const blocked = dateError || runError || (events && pending)
  const current = events ? query : history
  const rows: (LogEntry | RunLog)[] = blocked
    ? []
    : events
      ? (query.data?.entries ?? [])
      : (history.data?.entries ?? []).filter(
          (row) =>
            (operations
              ? (row.operation || row.scope === "operation") &&
                (action === "all" || action === (row.operation?.action ?? "other"))
              : scope === "all" || scope === row.scope) &&
            (level === "all" || level === row.level) &&
            row.at >= start &&
            row.at < end &&
            (!search ||
              row.message.toLowerCase().includes(search) ||
              row.operation?.target.toLowerCase().includes(search) ||
              row.id.includes(search)),
        )
  function change(update: (value: string) => void) {
    return (v: string) => {
      update(v)
      setPage(1)
    }
  }
  const reset = () => {
    setText("")
    setFrom("")
    setUntil("")
    setRun("")
    setExperiment("")
    setScope("all")
    setAction("all")
    setLevel("all")
    setPage(1)
  }
  const actions = (
    <Space>
      <Button
        icon={<RefreshCw size={14} />}
        aria-label="刷新历史"
        disabled={blocked}
        onClick={() => {
          setPage(1)
          void current.refetch()
        }}
        loading={current.isFetching}
      />
      <Button
        icon={<Download size={14} />}
        disabled={!rows.length || current.isFetching}
        onClick={() => downloadLogs(rows)}
      >
        {events && query.data?.truncated ? "导出最近 5,000 条" : "导出匹配项"}
      </Button>
    </Space>
  )
  const content = (
    <>
      <Space wrap>
        <Segmented options={["操作记录", "系统日志", "运行事件"]} value={mode} onChange={change(setMode)} />
        {events ? (
          <>
            <Select
              aria-label="按实验检索"
              style={{ width: 235 }}
              showSearch={{ optionFilterProp: "label" }}
              value={experiment}
              onChange={change(setExperiment)}
              loading={experiments.isLoading}
              options={[
                { label: "全部实验", value: "" },
                ...(experiments.data ?? []).map((item) => ({
                  value: item.id,
                  label: `${item.archived ? "已归档 · " : ""}${item.name} · ${item.id.slice(0, 8)}`,
                })),
              ]}
            />
            <Input
              aria-label="按运行编号检索"
              placeholder="如 R42"
              value={run}
              style={{ width: 115 }}
              allowClear
              maxLength={13}
              onChange={(e) => change(setRun)(e.target.value)}
            />
          </>
        ) : operations ? (
          <Select
            aria-label="操作类别"
            value={action}
            onChange={change(setAction)}
            options={options(operationNames, "全部操作")}
          />
        ) : (
          <Select
            aria-label="历史日志来源"
            value={scope}
            onChange={change(setScope)}
            options={options(scopes, "全部来源")}
          />
        )}
        <Select
          aria-label="历史日志级别"
          value={level}
          onChange={change(setLevel)}
          options={options(levels, "全部级别")}
        />
        <Input
          aria-label="搜索日志"
          prefix={<Search size={14} />}
          placeholder={events ? "运行消息" : operations ? "搜索操作或对象" : "消息、批次或标识"}
          value={text}
          maxLength={160}
          allowClear
          onChange={(e) => change(setText)(e.target.value)}
        />
        <Input
          type="datetime-local"
          aria-label="起始时间"
          value={from}
          onChange={(e) => change(setFrom)(e.target.value)}
        />
        <span className="context">至</span>
        <Input
          type="datetime-local"
          aria-label="结束时间"
          value={until}
          onChange={(e) => change(setUntil)(e.target.value)}
        />
        <Button onClick={reset}>重置</Button>
      </Space>
      <p className="fine-print">
        {events
          ? `显示 ${count(rows.length)} 条运行事件，随运行记录保存。点击编号打开运行。`
          : `匹配 ${count(rows.length)} / ${count(history.data?.entries.length ?? 0)} 条。保留当前文件和最近三份轮转文件，每份最多 1 MiB。`}
        时间按本机时区，包含结束分钟。
      </p>
      {current.error && <Alert type="error" title={current.error.message} />}
      {events && experiments.error && <Alert type="warning" title={experiments.error.message} />}
      {events && !blocked && query.data?.truncated && (
        <Alert type="warning" title="仅展示最近 5,000 条匹配事件。请缩小时间范围后分批导出。" />
      )}
      {!events && !!history.data?.writeFailures && (
        <Alert
          type="warning"
          title={`本次服务启动后有 ${count(history.data.writeFailures)} 条日志写入失败。仅内存记录会在服务退出或超过最近 200 条时丢失，请及时导出。`}
        />
      )}
      {!events && !!history.data?.skipped && (
        <Alert type="warning" title={`有 ${count(history.data.skipped)} 个日志文件或记录无法读取，已跳过。`} />
      )}
      {dateError && <Alert type="warning" title="请检查时间范围，开始时间需早于结束分钟的末尾。" />}
      {runError && <Alert type="warning" title="请输入运行编号，如 R42 或 42。" />}
      <Table<LogEntry | RunLog>
        size="small"
        rowKey="id"
        dataSource={rows}
        loading={current.isLoading || (events && pending)}
        pagination={{
          pageSize: 50,
          current: page,
          onChange: setPage,
          showSizeChanger: false,
          hideOnSinglePage: true,
          showLessItems: true,
        }}
        scroll={{ x: 680, y: "max(200px,calc(100dvh - 345px))" }}
        columns={[
          { title: "时间", dataIndex: "at", width: 178, render: dateTime },
          {
            title: events ? "运行与阶段" : operations ? "操作与对象" : "来源",
            width: events ? 143 : operations ? 185 : 62,
            render: (_, row) =>
              "runId" in row ? (
                <button
                  type="button"
                  className="link"
                  title={`实验 ${row.experimentId.slice(0, 8)} · 修订 ${row.revision}`}
                  onClick={() => {
                    onRun(row.runId)
                    onClose()
                  }}
                >
                  R{row.runNumber} · {stateNames[row.state]}
                </button>
              ) : operations ? (
                <>
                  {operationNames[row.operation?.action ?? "other"]}
                  <div className="context">{row.operation?.target ?? scopes[row.scope]}</div>
                </>
              ) : (
                scopes[row.scope]
              ),
          },
          {
            title: "级别",
            width: 62,
            render: (_, row) => (
              <span className={row.level === "error" ? "negative" : row.level === "warn" ? "caution" : "context"}>
                {levels[row.level]}
              </span>
            ),
          },
          {
            title: "消息",
            render: (_, row) => (
              <>
                {row.memoryOnly && <strong className="caution">仅内存 · </strong>}
                {row.message}
              </>
            ),
          },
        ]}
      />
    </>
  )
  return inline ? (
    <div className="operation-page">
      <div className="log-page-actions">{actions}</div>
      {content}
    </div>
  ) : (
    <Drawer open onClose={onClose} title="日志历史" size="min(980px,99vw)" extra={actions}>
      {content}
    </Drawer>
  )
}
