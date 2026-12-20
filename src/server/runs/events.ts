import type { Database } from "bun:sqlite"
import { downloadPrefix } from "../../contracts/http/format"
import type { LogSlice, RunEvent } from "../../contracts/http/runs"
import type { EventHistory, RunLog } from "../../contracts/http/system"
import { UserError } from "../errors"
import { attachment } from "../storage/artifacts"

const severity = `CASE e.state WHEN 'failed' THEN 'error'
     WHEN 'cancelled' THEN 'warn' WHEN 'interrupted' THEN 'warn' WHEN 'stopping' THEN 'warn' ELSE 'info' END`
const limit = 5000

function integer(value: string, min: number) {
  const parsed = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < min)
    throw new UserError("运行编号或时间范围无效。")
  return parsed
}

/** Filter before limiting so an old, specific run stays discoverable even with a large history. */
export function eventHistory(db: Database, query: Record<string, string | undefined>): EventHistory {
  const { experiment, run, from, until, level, q } = query
  const filters: string[] = []
  const args: (string | number)[] = []
  if (experiment) {
    if (!/^[0-9a-f-]{36}$/.test(experiment)) throw new UserError("实验编号无效。")
    filters.push("r.experiment_id=?")
    args.push(experiment)
  }
  if (run) {
    filters.push("r.number=?")
    args.push(integer(run, 1))
  }
  if (from) {
    filters.push("e.at>=?")
    args.push(integer(from, 0))
  }
  if (until) {
    filters.push("e.at<?")
    args.push(integer(until, 1))
  }
  if (level) {
    if (!["info", "warn", "error"].includes(level)) throw new UserError("日志级别无效。")
    filters.push(`(${severity})=?`)
    args.push(level)
  }
  if (q) {
    if (q.length > 160) throw new UserError("检索内容不能超过 160 个字符。")
    filters.push("instr(lower(r.name || ' ' || e.message),lower(?))>0")
    args.push(q)
  }
  const where = filters.length ? `WHERE ${filters.join(" AND ")}` : ""
  const entries = db
    .query<RunLog, (number | string)[]>(`SELECT 'event-' || e.rowid AS id,
       e.at, e.state, e.message, 'compute' AS scope, ${severity} AS level,
       r.id AS runId, r.number AS runNumber, r.name AS runName, r.experiment_id AS experimentId, r.revision
       FROM run_events e JOIN runs r ON r.id=e.run_id ${where}
       ORDER BY e.at DESC, e.rowid DESC LIMIT ${limit + 1}`)
    .all(...args)
  const truncated = entries.length > limit
  if (truncated) entries.pop()
  return { entries, truncated }
}

function checkRun(db: Database, id: string) {
  const run = db
    .query<{ number: number; name: string; createdAt: number }, [string]>(
      "SELECT number,name,created_at AS createdAt FROM runs WHERE id=?",
    )
    .get(id)
  if (!run) throw new UserError("找不到此运行。", 404)
  return run
}

const pageSize = 150
/** Seek by insertion order so incoming events with the same timestamp cannot displace a page. */
export function eventSlice(
  db: Database,
  id: string,
  options: { before?: string; q?: string; all?: boolean } = {},
): LogSlice {
  const { before, q, all } = options
  if (before || q) checkRun(db, id)
  const args: (string | number)[] = [id]
  if (before) args.push(integer(before, 1))
  if (q) {
    if (q.length > 160) throw new UserError("运行日志检索最多 160 个字符。")
    args.push(q)
  }
  const events = db
    .query<RunEvent, (string | number)[]>(`SELECT rowid AS sequence,at,state,message FROM run_events
   WHERE run_id=? ${before ? " AND rowid<?" : ""} ${q ? " AND instr(lower(message),lower(?))>0" : ""}
   ORDER BY rowid DESC ${all ? "" : `LIMIT ${pageSize + 1}`}`)
    .all(...args)
  const truncated = !all && events.length > pageSize
  if (truncated) events.pop()
  events.reverse()
  return { events, older: truncated ? (events[0]?.sequence ?? null) : null }
}

/** Snapshot the last event before streaming. A running experiment may continue to append. */
export function downloadEvents(db: Database, id: string, signal: AbortSignal) {
  const run = checkRun(db, id)
  const last =
    db.query<{ cursor: number | null }, [string]>("SELECT max(rowid) AS cursor FROM run_events WHERE run_id=?").get(id)
      ?.cursor ?? 0
  const read = db.query<RunEvent, [string, number, number]>(
    `SELECT rowid AS sequence,at,state,message FROM run_events WHERE run_id=? AND rowid>? AND rowid<=? ORDER BY rowid LIMIT 256`,
  )
  let next = 0
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      signal.throwIfAborted()
      const rows = read.all(id, next, last)
      const tail = rows.at(-1)
      if (tail) {
        next = tail.sequence
        controller.enqueue(
          encoder.encode(
            `${rows.map((item) => JSON.stringify({ run: run.number, name: run.name, ...item })).join("\n")}\n`,
          ),
        )
      }
      if (next >= last) controller.close()
      else if (!rows.length) controller.error(new Error("运行事件已删除"))
    },
  })
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Content-Disposition": attachment(`${downloadPrefix(run)}-events.jsonl`),
      "Cache-Control": "no-store",
    },
  })
}
