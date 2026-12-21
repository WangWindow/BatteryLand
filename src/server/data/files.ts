import type { Database } from "bun:sqlite"
import type { CellProfile } from "../../contracts/compute/signals"
import { type Cart, type CartFile, lifeRanges, type SelectionInfo } from "../../contracts/http/catalog"
import {
  type BulkSelection,
  type FilePage,
  type FileQuery,
  type IndexedFile,
  pageSize,
  type Selection,
  selectedFiles,
} from "../../contracts/http/data"
import type { AnalyzedCell, CellPage } from "../../contracts/http/observations"
import { UserError } from "../errors"
import { catalogJoin, fingerprint, pruneProfiles } from "./catalog"
import { normalizedId } from "./identity"

const filters = {
  all: "1",
  matched: "f.cycles IS NOT NULL",
  unmatched: "f.label_key IS NULL",
  invalid: "f.label_key IS NOT NULL AND f.cycles IS NULL",
  selected: "f.selected=1",
  duplicates: "f.copies>1",
  sharedNames: "EXISTS(SELECT 1 FROM files f2 WHERE f2.name_key=f.name_key AND f2.source_id<>f.source_id)",
} satisfies Record<FileQuery["filter"], string>

const sameContent = `SELECT count(*) FROM file_reviews r2 JOIN files f2 ON f2.id=r2.file_id
  WHERE r2.digest=r.digest AND f2.source_id=f.source_id`
// SQLite can otherwise start with every file in the source for each curve.
// Keep the indexed lookup order: cell key, digest, then file ID.
const sameIdentity = `SELECT count(*) FROM cell_profiles p2
  CROSS JOIN file_reviews r2 ON r2.digest=p2.digest
  CROSS JOIN files f2 ON f2.id=r2.file_id WHERE p2.cell_key=p.cell_key AND f2.source_id=f.source_id`
const reviews = {
  all: "1",
  pending: "r.file_id IS NULL",
  incomplete:
    "NOT EXISTS(SELECT 1 FROM cell_observations o WHERE o.digest=r.digest AND json_type(p.quality,'$.stats')='object')",
  failed: "r.error IS NOT NULL",
  ready: "p.digest IS NOT NULL",
  issues: "p.issue_count>0",
  clear: "p.issue_count=0",
  copies: `r.digest IS NOT NULL AND (${sameContent})>1`,
  conflicting: `r.digest IS NOT NULL AND (SELECT count(DISTINCT f2.cycles) FROM file_reviews r2 JOIN files f2 ON f2.id=r2.file_id
    WHERE r2.digest=r.digest AND f2.source_id=f.source_id)>1`,
  libraryCopies:
    "r.digest IS NOT NULL AND EXISTS(SELECT 1 FROM file_reviews r2 WHERE r2.digest=r.digest AND r2.file_id<>r.file_id)",
  libraryConflicts: `r.digest IS NOT NULL AND (SELECT count(DISTINCT f2.cycles) FROM file_reviews r2 JOIN files f2 ON f2.id=r2.file_id WHERE r2.digest=r.digest)>1`,
  identity: `p.cell_key IS NOT NULL AND (${sameIdentity})>1`,
} satisfies Record<NonNullable<FileQuery["review"]>, string>

const columns = {
  name: "f.name COLLATE NOCASE",
  group: "f.group_name COLLATE NOCASE",
  bytes: "f.bytes",
  cycles: "f.cycles",
  modifiedAt: "f.modified_at",
} satisfies Record<FileQuery["sort"], string>

type FileRow = Omit<IndexedFile, "selected" | "review"> & {
  selected: number
  checkedAt: number | null
  error: string | null
  material: string
  digest: string
  metadata: string
  quality: string
  identical: number
  related: number
}

function toFile(row: FileRow): IndexedFile {
  const { selected, checkedAt, error, digest, material, metadata, quality, identical, related, ...file } = row
  const base = { ...file, selected: Boolean(selected) }
  if (checkedAt === null) return base
  if (error !== null) return { ...base, review: { error, checkedAt, profile: null } }
  const profile: CellProfile = { metadata: JSON.parse(metadata), quality: JSON.parse(quality) }
  return { ...base, review: { checkedAt, error: null, digest, material, identical, related, profile } }
}

export const peakBand = `CASE WHEN p.digest IS NULL THEN NULL WHEN p.temperature_max IS NULL THEN 'unknown'
  WHEN p.temperature_max<0 THEN 'sub0' WHEN p.temperature_max<15 THEN '0to15'
  WHEN p.temperature_max<30 THEN '15to30' WHEN p.temperature_max<45 THEN '30to45' ELSE 'over45' END`

// Only validated integer bounds and the keys generated from them enter this constant.
export const lifeBand = `CASE WHEN f.cycles IS NULL THEN NULL ${lifeRanges
  .map(({ band, max }) => `${max === null ? "ELSE" : `WHEN f.cycles <= ${max} THEN`} '${band}'`)
  .join(" ")} END`

/** Drill-down, pagination and bulk selection all use the same bound predicates. */
export function fileScope(db: Database, sourceId: string | undefined, q: FileQuery) {
  const conditions: string[] = [filters[q.filter], reviews[q.review ?? "all"]]
  const values: (string | number)[] = []
  function add(condition: string, value?: string | number) {
    if (value === "" || value === undefined) return
    conditions.push(condition)
    values.push(value)
  }
  if (
    (q.minAh && q.maxAh && Number(q.minAh) > Number(q.maxAh)) ||
    (q.minTemp && q.maxTemp && Number(q.minTemp) > Number(q.maxTemp))
  ) {
    throw new UserError("范围下限不能高于上限。")
  }
  add("f.source_id=?", sourceId)
  if (q.relatedTo) {
    if (!sourceId) throw new UserError("关联文件查询需要指定数据源。")
    const target = db
      .query<{ name: string; digest: string | null; cellKey: string | null }, [string, string]>(
        `SELECT f.name_key AS name,r.digest,p.cell_key AS cellKey FROM ${catalogJoin} WHERE f.source_id=? AND f.id=?`,
      )
      .get(sourceId, q.relatedTo)
    if (!target) throw new UserError("文件已移除，请刷新目录。", 409)
    conditions.push("(f.name_key=? OR r.digest=? OR p.cell_key=?)")
    values.push(target.name, target.digest ?? "", target.cellKey ?? "")
  }
  add("f.group_name=?", q.group)
  add(`(${lifeBand})=?`, q.life)
  add("instr(lower(f.group_name||'/'||f.name||' '||coalesce(p.cell_key,'')),lower(?))>0", q.search)
  add("p.material=?", q.material)
  add("json_extract(p.metadata,'$.cathode')=?", q.cathode)
  add("p.form=?", q.form)
  add("p.capacity_band=?", q.capacity)
  add(`(${peakBand})=?`, q.peak)
  if (q.minAh) add("p.nominal_ah>=?", Number(q.minAh))
  if (q.maxAh) add("p.nominal_ah<=?", Number(q.maxAh))
  if (q.minTemp) add("p.temperature_max>=?", Number(q.minTemp))
  if (q.maxTemp) add("p.temperature_min<=?", Number(q.maxTemp))
  add("json_extract(p.metadata,'$.chargeRates')=?", q.chargeProtocol)
  add("json_extract(p.metadata,'$.dischargeRates')=?", q.dischargeProtocol)
  if (q.chargeRate)
    add("EXISTS(SELECT 1 FROM json_each(p.metadata,'$.chargeRates') WHERE value=?)", Number(q.chargeRate))
  if (q.dischargeRate)
    add("EXISTS(SELECT 1 FROM json_each(p.metadata,'$.dischargeRates') WHERE value=?)", Number(q.dischargeRate))
  add("EXISTS(SELECT 1 FROM json_each(p.quality,'$.issues') WHERE json_extract(value,'$.rule')=?)", q.issue)
  const from = `FROM ${catalogJoin} WHERE ${conditions.join(" AND ")}`
  return { from, values }
}

export interface SelectedFile {
  cellId: string | null
  id: string
  group: string
  name: string
  bytes: number
  cycles: number | null
  labelKey: string | null
  labelFile: string | null
  rawLabel: number | null
  digest: string | null
  error: string | null
  issueCount: number | null
  outdated: number
}

/** Resolve the whole range in a stable order. Inspection plans never modify the dataset selection. */
export function selection(db: Database, sourceId: string, key?: string, query: FileQuery = selectedFiles) {
  const { from, values } = fileScope(db, sourceId, query)
  const files = db
    .query<SelectedFile, (string | number)[]>(`SELECT f.id, f.group_name AS "group",f.name,f.bytes,f.cycles,
    f.label_key AS labelKey,f.label_file AS labelFile,f.raw_label AS rawLabel,
    r.digest,r.error,p.issue_count AS issueCount,json_extract(p.metadata,'$.cellId') AS cellId,
    (r.digest IS NOT NULL AND ${reviews.incomplete}) AS outdated ${from}
    ORDER BY f.group_name,f.name`)
    .all(...values)
  const summary: SelectionInfo = {
    key: fingerprint(files),
    count: files.length,
    bytes: 0,
    reviewed: 0,
    outdated: 0,
    failed: 0,
    labelled: 0,
    contents: 0,
    labelledContents: 0,
    conflicts: 0,
    problems: 0,
    groups: [],
  }
  if (key !== undefined && (key !== summary.key || !files.length))
    throw new UserError("文件范围或分析索引已变化，请刷新后重新确认。", 409)
  const contents = new Map<string, SelectedFile>()
  const conflicts = new Set<string>()
  const groups = new Map<string, number>()
  for (const file of files) {
    summary.bytes += file.bytes
    groups.set(file.group, (groups.get(file.group) ?? 0) + 1)
    if (file.digest) {
      const first = contents.get(file.digest)
      // Prefer a labelled copy. Equal labels resolve to the stable folder and file order.
      if (!first || (first.cycles === null && file.cycles !== null)) contents.set(file.digest, file)
      else if (file.cycles !== null && first.cycles !== file.cycles) conflicts.add(file.digest)
      summary.reviewed++
    }
    if (file.issueCount) summary.problems++
    if (file.outdated) summary.outdated++
    if (file.error) summary.failed++
    if (file.cycles !== null) summary.labelled++
  }
  summary.contents = contents.size
  summary.labelledContents = [...contents.values()].filter((f) => f.cycles !== null).length
  summary.conflicts = conflicts.size
  summary.groups = Array.from(groups, ([name, count]) => ({ name, count }))
  return { files, summary, contents, conflicts }
}

/** Only the open cart requests the selected rows. Reuse the same verified membership key as bulk selection. */
export function cart(db: Database, sourceId: string): Cart {
  const { files, summary, contents, conflicts } = selection(db, sourceId)
  const groups = new Map<string, CartFile[]>()
  for (const file of files) {
    const { id, group, name, bytes, digest, cycles, error, cellId } = file
    const kept = digest ? contents.get(digest) : undefined
    const target = groups.get(group) ?? []
    target.push({
      id,
      group,
      name,
      bytes,
      digest,
      cycles,
      error,
      cellId,
      duplicateOf: kept && kept !== file ? `${kept.group}/${kept.name}` : null,
      conflict: !!digest && conflicts.has(digest),
    })
    groups.set(group, target)
  }
  return {
    summary,
    groups: [...groups].map(([name, files]) => ({
      name,
      files,
      membership: membershipKey(
        files
          .map((f) => f.id)
          .sort()
          .join(""),
      ),
    })),
  }
}

function membershipKey(ids: string) {
  return new Bun.CryptoHasher("sha256").update(ids).digest("hex")
}

function matching(db: Database, sourceId: string, q: FileQuery) {
  const { from, values } = fileScope(db, sourceId, q)
  // Fixed-width IDs allow one compact, deterministic membership token without materializing every file in JS.
  const { ids, selected } = db
    .query<{ ids: string; selected: number }, (string | number)[]>(`
        SELECT coalesce(group_concat(id,''),'') ids,coalesce(sum(selected),0) selected
        FROM (SELECT f.id,f.selected ${from} ORDER BY f.id)`)
    .get(...values) ?? { ids: "", selected: 0 }
  return {
    from,
    values,
    selected,
    total: ids.length / 32,
    membership: membershipKey(ids),
  }
}

const fileColumns = `SELECT f.id,f.group_name AS "group",f.name,f.bytes,f.modified_at AS modifiedAt,
      f.cycles,f.label_file AS labelFile,f.label_key AS labelKey,f.raw_label AS rawLabel,f.copies,f.selected,
      r.digest,r.checked_at AS checkedAt,r.error,p.material,p.metadata,p.quality,
      (${sameContent}) AS identical,(${sameIdentity}) AS related`

/** Prefer labelled copies, then use the same stable path order as dataset creation. */
export function analyzedCells(db: Database, sourceId: string | undefined, after = ""): CellPage {
  if (after && !/^[0-9a-f]{64}$/.test(after)) throw new UserError("电池目录游标无效。")
  type Details = Pick<
    AnalyzedCell,
    "maxCycle" | "firstAh" | "validPoints" | "sourceName" | "sourceId" | "paths" | "maxLabel"
  > & { audit: string | null; conflict: number }
  const limit = 250
  const rows = db
    .query<FileRow & Details, string[]>(`WITH ranked AS (
    SELECT f.id, r.digest, f.cycles,
      row_number() OVER(PARTITION BY r.digest ORDER BY f.cycles IS NULL, f.group_name,f.name,f.source_id) AS rank,
      count(*) OVER(PARTITION BY r.digest) AS paths,
      max(f.cycles) OVER(PARTITION BY r.digest) AS maxLabel,
      min(f.cycles) OVER(PARTITION BY r.digest) IS NOT max(f.cycles) OVER(PARTITION BY r.digest) AS conflict
    FROM file_reviews r JOIN files f ON f.id=r.file_id
    WHERE r.digest>? ${sourceId ? "AND f.source_id=?" : ""}
  ), batch AS (SELECT * FROM ranked WHERE rank=1 ORDER BY digest LIMIT ${limit + 1})
  ${fileColumns}, b.paths,b.conflict,b.maxLabel,f.source_id AS sourceId,s.name AS sourceName,
    o.audit,o.max_cycle AS maxCycle,o.first_ah AS firstAh,coalesce(o.valid_points,0) AS validPoints
  FROM ${catalogJoin} JOIN batch b ON b.id=f.id JOIN sources s ON s.id=f.source_id
    LEFT JOIN cell_observations o ON r.digest=o.digest ORDER BY b.digest`)
    .all(...(sourceId ? [after, sourceId] : [after]))
  const items = rows
    .slice(0, limit)
    .map(({ audit, maxCycle, firstAh, validPoints, sourceId, sourceName, paths, conflict, maxLabel, ...row }) => {
      const file = toFile(row)
      if (!file.review?.profile) throw new UserError("电池的分析索引不完整。", 409)
      return {
        ...file,
        review: file.review,
        sourceId,
        sourceName,
        paths,
        conflicting: !!conflict,
        maxLabel,
        audit: audit ? JSON.parse(audit) : null,
        maxCycle,
        firstAh,
        validPoints,
      }
    })
  return { items, after: rows.length > limit ? (items.at(-1)?.review.digest ?? null) : null }
}

/** The curve preview rechecks the recorded content digest before decoding the source. */
export function indexedFile(db: Database, sourceId: string, fileId: string) {
  const row = db
    .query<FileRow, [string, string]>(`${fileColumns} FROM ${catalogJoin} WHERE f.source_id=? AND f.id=?`)
    .get(sourceId, fileId)
  if (!row) throw new UserError("未找到原始文件，可能已替换或移除。域分析记录仍保留。", 409)
  return toFile(row)
}

export function savedFile(
  db: Database,
  sourceId: string,
  cell: { group: string; name: string; digest: string; actual: number | null },
) {
  const row = db
    .query<FileRow, [string, string, string, string, number | null]>(`${fileColumns} FROM ${catalogJoin}
    WHERE f.source_id=? AND f.group_name=? AND f.name=? AND r.digest=? AND f.cycles IS ?`)
    .get(sourceId, cell.group, cell.name, cell.digest, cell.actual)
  if (!row) throw new UserError("原始电芯不可用或与运行时的内容、标签不一致。历史预测已保留。", 409)
  return toFile(row)
}

export function listFiles(db: Database, sourceId: string, options: FileQuery): FilePage {
  const { from, values, total, selected, membership } = matching(db, sourceId, options)
  const page = Math.min(options.page, Math.max(1, Math.ceil(total / pageSize)))
  const rows = db
    .query<FileRow, (string | number)[]>(`
    ${fileColumns}
      ${from} ORDER BY ${columns[options.sort]} ${options.order === "desc" ? "DESC" : "ASC"} NULLS LAST,f.group_name,f.name
      LIMIT ? OFFSET ?`)
    .all(...values, pageSize, (page - 1) * pageSize)
  return { page, total, selected, membership, items: rows.map(toFile) }
}

export function bulkSelection(db: Database, sourceId: string, { query, mode, expected }: BulkSelection) {
  return db.transaction(() => {
    const { membership, from, values, total } = matching(db, sourceId, query)
    if (expected !== membership || !total) throw new UserError("目录内容已变化，请刷新后重新选择。", 409)
    // Freeze matching IDs before changing any selected flags used by the predicate.
    const targets = `WITH targets AS MATERIALIZED (SELECT f.id ${from})`
    if (mode === "replace") {
      db.run(`${targets} UPDATE files SET selected = (id IN targets) WHERE source_id=?`, [...values, sourceId])
    } else {
      db.run(`${targets} UPDATE files SET selected=? WHERE id IN targets`, [...values, Number(mode === "add")])
    }
    return { total }
  })()
}

export function updateSelection(db: Database, sourceId: string, change: Selection) {
  if ("folders" in change) {
    const { folders, selected, scannedAt } = change
    return db.transaction(() => {
      const current = db.query("SELECT 1 FROM sources WHERE id=? AND scanned_at=?").get(sourceId, scannedAt)
      if (!current) throw new UserError("目录索引已更新，请重新选择文件夹。", 409)
      if (folders === "all") {
        db.run("UPDATE files SET selected=? WHERE source_id=?", [Number(selected), sourceId])
        return
      }
      // Freeze the folder set and apply a multi-folder marquee as one operation.
      const scope = "source_id=? AND group_name IN (SELECT value FROM json_each(?))"
      const params = [sourceId, JSON.stringify(folders)]
      const row = db
        .query<{ n: number }, string[]>(`SELECT count(DISTINCT group_name) n FROM files WHERE ${scope}`)
        .get(...params)
      if (row?.n !== folders.length) throw new UserError("部分文件夹已不存在，请重新选择。", 409)
      db.run(`UPDATE files SET selected=? WHERE ${scope}`, [Number(selected), ...params])
    })()
  }
  const update = db.query("UPDATE files SET selected = ? WHERE source_id = ? AND id = ?")
  db.transaction(() => {
    for (const id of change.ids) {
      if (!update.run(Number(change.selected), sourceId, id).changes) {
        throw new UserError("文件索引已变化，请刷新后重新选择。", 409)
      }
    }
  })()
}

/** Preserve checks and selections for unchanged fingerprints, including label-only changes. */
export function replaceFiles(db: Database, sourceId: string, files: IndexedFile[]) {
  const current = new Set(files.map((f) => f.id))
  const previous = db
    .query<{ id: string; selected: number }, [string]>("SELECT id,selected FROM files WHERE source_id=?")
    .all(sourceId)
  const remove = db.query("DELETE FROM files WHERE id=?")
  let dropped = 0
  for (const row of previous) {
    if (current.has(row.id)) continue
    remove.run(row.id)
    dropped += row.selected
  }
  const insert = db.query(`INSERT INTO files
    (id,source_id,group_name,name,bytes,modified_at,cycles,label_file,label_key,raw_label,copies,name_key)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET cycles=excluded.cycles,label_file=excluded.label_file,
      label_key=excluded.label_key,raw_label=excluded.raw_label,copies=excluded.copies`)
  for (const f of files) {
    insert.run(
      f.id,
      sourceId,
      f.group,
      f.name,
      f.bytes,
      f.modifiedAt,
      f.cycles,
      f.labelFile,
      f.labelKey,
      f.rawLabel,
      f.copies,
      normalizedId(f.name),
    )
  }
  if (previous.length) pruneProfiles(db)
  return dropped
}
