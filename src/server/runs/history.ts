import type { Database } from "bun:sqlite"
import type { FinishedTask, HistoryGroup, TaskHistory } from "../../contracts/http/system"
import { fingerprint } from "../data/catalog"
import { UserError } from "../errors"

const succeeded = "state IN ('succeeded','ready')"

function historyGroup(value: string | undefined): HistoryGroup {
  if (value === "success" || value === "failure") return value
  throw new UserError("请选择已完成或异常任务。")
}

/** The confirmation applies only to rows the operator reviewed, across all pages of that group. */
function selection(db: Database, group: HistoryGroup) {
  const condition = group === "success" ? succeeded : `NOT (${succeeded})`
  const entries = db
    .query<{ id: string; kind: string; finishedAt: number }, []>(`SELECT kind,id,finishedAt FROM task_history
   WHERE ${condition} ORDER BY finishedAt DESC,id`)
    .all()
  return { condition, key: fingerprint(entries), count: entries.length }
}

export function readHistory(db: Database, value: string | undefined, offset: string | undefined): TaskHistory {
  const group = historyGroup(value)
  const start = Number(offset ?? 0)
  if (!Number.isSafeInteger(start) || start < 0) throw new UserError("分页位置无效。")
  const { condition, key, count } = selection(db, group)
  const items = db
    .query<FinishedTask, [number]>(`SELECT * FROM task_history WHERE ${condition}
   ORDER BY finishedAt DESC,id LIMIT 30 OFFSET ?`)
    .all(start)
  const other =
    db.query<{ n: number }, []>(`SELECT count(*) AS n FROM task_history WHERE NOT (${condition})`).get()?.n ?? 0
  return { items, key, success: group === "success" ? count : other, failure: group === "failure" ? count : other }
}

export function dismissHistory(db: Database, value: string | undefined, key: string | undefined) {
  const group = historyGroup(value)
  return db.transaction(() => {
    const snapshot = selection(db, group)
    if (key !== snapshot.key) throw new UserError("任务记录已变化，请刷新后再清理。", 409)
    const { changes } = db.run(`INSERT OR REPLACE INTO dismissed_tasks(kind,id,finished_at)
     SELECT kind,id,finishedAt FROM task_history WHERE ${snapshot.condition}`)
    return { count: changes }
  })()
}
