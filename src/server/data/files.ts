import type { Database } from "bun:sqlite"
import type { FilePage, FileQuery, IndexedFile, Selection } from "../../contracts/http/data"
import { pageSize } from "../../contracts/http/data"
import { UserError } from "../errors"

const filters = {
  all: "1",
  matched: "cycles IS NOT NULL",
  unmatched: "label_key IS NULL",
  invalid: "label_key IS NOT NULL AND cycles IS NULL",
  selected: "selected = 1",
  duplicates: "copies > 1",
} satisfies Record<FileQuery["filter"], string>

const columns = {
  name: "name COLLATE NOCASE",
  group: "group_name COLLATE NOCASE",
  bytes: "bytes",
  cycles: "cycles",
  modifiedAt: "modified_at",
} satisfies Record<FileQuery["sort"], string>

type FileRow = Omit<IndexedFile, "selected"> & { selected: number }

export function listFiles(db: Database, sourceId: string, options: FileQuery): FilePage {
  // Only the column and filter fragments above enter the SQL. All search values use bindings.
  const where = `source_id = ? AND (? = '' OR group_name = ?) AND ${filters[options.filter]}
    AND (? = '' OR instr(lower(group_name || '/' || name), lower(?)) > 0)`
  const bindings: [string, string, string, string, string] = [
    sourceId,
    options.group,
    options.group,
    options.search,
    options.search,
  ]
  const total =
    db.query<{ total: number }, typeof bindings>(`SELECT count(*) total FROM files WHERE ${where}`).get(...bindings)
      ?.total ?? 0
  const page = Math.min(options.page, Math.max(1, Math.ceil(total / pageSize)))
  const rows = db
    .query<FileRow, [...typeof bindings, number, number]>(`
    SELECT id, group_name AS "group", name, bytes, modified_at AS modifiedAt, cycles,
           label_file AS labelFile, label_key AS labelKey, raw_label AS rawLabel, copies, selected
      FROM files WHERE ${where}
     ORDER BY ${columns[options.sort]} ${options.order === "desc" ? "DESC" : "ASC"} NULLS LAST, group_name, name
     LIMIT ? OFFSET ?`)
    .all(...bindings, pageSize, (page - 1) * pageSize)
  return { page, total, items: rows.map((row) => ({ ...row, selected: Boolean(row.selected) })) }
}

export function updateSelection(db: Database, sourceId: string, change: Selection) {
  const update = db.query("UPDATE files SET selected = ? WHERE source_id = ? AND id = ?")
  db.transaction(() => {
    for (const id of change.ids) {
      if (!update.run(Number(change.selected), sourceId, id).changes) {
        throw new UserError("文件索引已变化，请刷新后重新选择。", 409)
      }
    }
  })()
}

/** Called inside the source transaction so a failed rescan always leaves the previous index intact. */
export function replaceFiles(db: Database, sourceId: string, files: IndexedFile[]) {
  const previous = db
    .query<{ id: string }, [string]>("SELECT id FROM files WHERE source_id = ? AND selected = 1")
    .all(sourceId)
  const selected = new Set(previous.map((row) => row.id))
  db.run("DELETE FROM files WHERE source_id = ?", [sourceId])
  const insert = db.query(`INSERT INTO files
    (id, source_id, group_name, name, bytes, modified_at, cycles, label_file, label_key, raw_label, copies, selected)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  for (const file of files) {
    insert.run(
      file.id,
      sourceId,
      file.group,
      file.name,
      file.bytes,
      file.modifiedAt,
      file.cycles,
      file.labelFile,
      file.labelKey,
      file.rawLabel,
      file.copies,
      Number(selected.delete(file.id)),
    )
  }
  return selected.size
}
