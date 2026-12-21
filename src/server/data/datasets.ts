import type { Database } from "bun:sqlite"
import { defaultQuery } from "../../contracts/http/data"
import type {
  DatasetDetail,
  DatasetMember,
  DatasetSummary,
  DatasetVersion,
  PartitionSummary,
  Rename,
  SaveDataset,
  SavedVersion,
  SplitVersion,
  VersionRef,
} from "../../contracts/http/datasets"
import { UserError } from "../errors"
import { fingerprint } from "./catalog"
import { selection } from "./files"

const versions = `SELECT v.id, v.dataset_id AS datasetId, d.name, d.note,v.version, v.source_id AS sourceId,
  v.source_name AS sourceName, v.scanned_at AS scannedAt, v.created_at AS createdAt, v.signature,
  count(*) AS files, count(m.cycles) AS labelled, count(DISTINCT m.digest) AS contents,
  (SELECT count(*) FROM split_versions WHERE version_id=v.id AND removed=0) AS splits
  FROM dataset_versions v JOIN datasets d ON d.id=v.dataset_id
  JOIN dataset_members m ON m.version_id=v.id`

/** 侧栏只需名称和各组数量，选择划分后才读取成员。 */
export function listDatasets(db: Database): DatasetSummary[] {
  const list = db
    .query<DatasetVersion, []>(`${versions} WHERE v.removed=0 GROUP BY v.id ORDER BY v.created_at DESC,v.rowid DESC`)
    .all()
  const groups = new Map<string, PartitionSummary[]>()
  const rows = db.query<Omit<PartitionSummary, "counts"> & { versionId: string } & PartitionSummary["counts"], []>(
    `SELECT s.version_id AS versionId,s.id,s.version,s.name,json_extract(s.parameters,'$.mode') AS mode,
      m.train,m.validation,m.test,m.excluded FROM split_versions s JOIN split_counts m ON m.split_id=s.id
      WHERE s.removed=0 ORDER BY s.version DESC`,
  )
  for (const { versionId, train, validation, test, excluded, ...item } of rows.iterate()) {
    const parts = groups.get(versionId) ?? []
    parts.push({ ...item, counts: { train, validation, test, excluded } })
    groups.set(versionId, parts)
  }
  return list.map((v) => ({ ...v, partitions: groups.get(v.id) ?? [] }))
}

export function resourceName(raw: string) {
  const name = raw.normalize("NFC").trim()
  if (!name || /[\p{Cc}/\\]/u.test(name)) throw new UserError("名称不能为空或包含路径分隔符、控制字符。")
  return name
}
export function datasetId(db: Database, request: Pick<SaveDataset, "datasetId" | "name" | "note">) {
  if (request.datasetId && request.name === undefined) {
    if (!db.query("SELECT 1 FROM datasets WHERE id=? AND original_name IS NULL").get(request.datasetId))
      throw new UserError("要追加版本的数据集不存在。", 404)
    return request.datasetId
  }
  if (request.datasetId || !request.name) throw new UserError("请指定已有数据集，或填写新名称。")
  const name = resourceName(request.name)
  if (db.query("SELECT 1 FROM datasets WHERE name=?").get(name))
    throw new UserError("数据集名称已存在。可选择已有数据集并保存新版本。", 409)
  const id = crypto.randomUUID()
  db.run("INSERT INTO datasets(id,name,created_at,note) VALUES(?,?,?,?)", [
    id,
    name,
    Date.now(),
    request.note?.trim() ?? "",
  ])
  return id
}

export function nextDatasetVersion(db: Database, parent: string) {
  const row = db
    .query<{ version: number }, [string]>(
      "UPDATE datasets SET last_version=last_version+1 WHERE id=? RETURNING last_version AS version",
    )
    .get(parent)
  if (!row) throw new UserError("数据集已被删除。", 409)
  return row.version
}

export function freezeMembers(db: Database, version: string, ids: string[]) {
  const result = db.run(
    `INSERT INTO dataset_members(version_id,file_id,source_id,group_name,name,bytes,digest,cycles,raw_label,label_file,label_key,name_key)
      SELECT ?,f.id,f.source_id,f.group_name,f.name,f.bytes,r.digest,f.cycles,f.raw_label,f.label_file,f.label_key,f.name_key
      FROM json_each(?) chosen JOIN files f ON f.id=chosen.value JOIN file_reviews r ON r.file_id=f.id
      JOIN sources s ON s.id=f.source_id WHERE s.issue IS NULL AND r.digest IS NOT NULL`,
    [version, JSON.stringify(ids)],
  )
  if (result.changes !== ids.length) throw new UserError("原文件或索引已变化，请重新预览。", 409)
}

export function saveDataset(db: Database, input: SaveDataset): SavedVersion {
  return db.transaction(() => {
    const source = db
      .query<{ name: string; scannedAt: number; issue: string | null }, [string]>(
        "SELECT name,scanned_at AS scannedAt,issue FROM sources WHERE id=?",
      )
      .get(input.sourceId)
    if (!source || source.issue) throw new UserError("数据源不可用，请刷新目录后再保存。", 409)
    const { files: selected, summary, contents } = selection(db, input.sourceId, input.key)
    if (summary.count !== summary.reviewed)
      throw new UserError("部分文件尚未成功检查。请完成质量检查或将其移出选择。", 409)
    if (summary.conflicts) throw new UserError("相同内容的电芯存在不同寿命标签。请在购物车核对，移出冲突的副本。", 409)
    const files = selected.filter((file) => file.digest && contents.get(file.digest) === file)
    const parent = datasetId(db, input)
    // The view and file timestamp may change without changing the scientific inputs.
    const signature = fingerprint([
      input.sourceId,
      files.map((f) => [f.group, f.name, f.digest, f.cycles, f.rawLabel, f.labelFile, f.labelKey]),
    ])
    const previous = db
      .query<VersionRef, [string, string]>("SELECT id,version FROM dataset_versions WHERE dataset_id=? AND signature=?")
      .get(parent, signature)
    if (previous) {
      db.run("UPDATE dataset_versions SET removed=0 WHERE id=? AND removed=1", [previous.id])
      return { ...previous, reused: true }
    }
    const id = crypto.randomUUID()
    const version = nextDatasetVersion(db, parent)
    db.run(
      `INSERT INTO dataset_versions(id,dataset_id,version,source_id,source_name,scanned_at,created_at,signature,selection_view)
      VALUES(?,?,?,?,?,?,?,?,?)`,
      [
        id,
        parent,
        version,
        input.sourceId,
        source.name,
        source.scannedAt,
        Date.now(),
        signature,
        JSON.stringify(input.query),
      ],
    )
    freezeMembers(
      db,
      id,
      files.map((f) => f.id),
    )
    return { id, version, reused: false }
  })()
}

/** m is frozen, f and r are its current file and latest review. */
export const memberState = `CASE WHEN f.id IS NULL THEN 'removed'
      WHEN r.digest IS NULL THEN 'unverified'
      WHEN r.digest<>m.digest THEN 'changed'
      WHEN f.cycles IS NOT m.cycles OR f.label_key IS NOT m.label_key OR f.label_file IS NOT m.label_file
        OR f.raw_label IS NOT m.raw_label THEN 'relabelled'
      ELSE 'current' END`

/** The first zero-based index that reaches a frozen EOL leaves exactly that many usable records.
 *  Older profiles without a number prefix still undergo the full feature-time check.
 */
export const cycleNumberLimit = `(SELECT min(n.key) FROM json_each(p.quality,'$.numberPrefix') n
  WHERE n.atom >= m.cycles AND n.key + 1 < m.cycles)`

type MemberRow = Omit<DatasetMember, "unreadableSignal"> & { unreadableSignal: number }

export const profileFields = `m.file_id AS id,m.source_id AS sourceId,m.group_name AS "group",m.name,m.bytes,m.digest,m.cycles,
    m.raw_label AS rawLabel,m.label_file AS labelFile,m.label_key AS labelKey,
    json_extract(p.metadata,'$.cellId') AS cellId,p.material,p.nominal_ah AS nominalAh,
    json_extract(p.quality,'$.cycles') AS records,${cycleNumberLimit} AS rawLimit,json_extract(p.quality,'$.points') AS points,
    p.issue_count AS problems,
    json_extract(p.quality,'$.points')=0 OR json_extract(p.quality,'$.cycles')=(
      SELECT sum(json_extract(value,'$.count')) FROM json_each(p.quality,'$.issues')
      WHERE json_extract(value,'$.rule') IN ('empty','noDischarge')
    ) AS unreadableSignal`

/** All frozen fields come from the version. The current index only supplies availability. */
export function readMembers(db: Database, id: string): DatasetMember[] {
  const rows = db
    .query<
      MemberRow,
      [string]
    >(`SELECT ${profileFields},coalesce(origin.name,v.source_name) AS sourceName, ${memberState} AS state
    FROM dataset_members m JOIN cell_profiles p ON p.digest=m.digest
    JOIN dataset_versions v ON v.id=m.version_id
    LEFT JOIN sources origin ON origin.id=m.source_id
    LEFT JOIN files f ON f.source_id=m.source_id AND f.group_name=m.group_name AND f.name=m.name
    LEFT JOIN file_reviews r ON r.file_id=f.id WHERE m.version_id=? ORDER BY m.group_name,m.name,m.source_id`)
    .all(id)
  if (!rows.length) throw new UserError("未找到该数据集版本。", 404)
  return rows.map((row) => ({ ...row, unreadableSignal: !!row.unreadableSignal }))
}

type SplitRow = Omit<SplitVersion, "counts"> & SplitVersion["counts"]
export function getDataset(db: Database, id: string): DatasetDetail {
  const version = db.query<DatasetVersion, [string]>(`${versions} WHERE v.id=? AND v.removed=0 GROUP BY v.id`).get(id)
  if (!version) throw new UserError("未找到该数据集版本。", 404)
  const selectionView = db
    .query<{ view: string | null }, [string]>("SELECT selection_view AS view FROM dataset_versions WHERE id=?")
    .get(id)?.view
  const merged = db
    .query<{ history: string | null }, [string]>("SELECT merged_from AS history FROM dataset_versions WHERE id=?")
    .get(id)?.history
  const sourcePresent = Boolean(db.query("SELECT 1 FROM sources WHERE id=?").get(version.sourceId))
  const splits = db
    .query<
      SplitRow,
      [string]
    >(`SELECT s.id,s.version,s.name,s.binding,json_extract(s.parameters,'$.mode') AS mode,u.experiments,u.analyses,u.runs,u.retained,s.created_at AS createdAt,s.signature,
    m.train,m.validation,m.test,m.excluded FROM split_versions s
    JOIN split_access u ON u.id=s.id JOIN split_counts m ON m.split_id=s.id WHERE s.version_id=? AND s.removed=0 ORDER BY s.version DESC`)
    .all(id)
  return {
    version,
    members: readMembers(db, id),
    mergedFrom: merged ? JSON.parse(merged) : undefined,
    sourcePresent,
    selectionView: selectionView ? JSON.parse(selectionView) : defaultQuery,
    splits: splits.map(({ train, validation, test, excluded, ...row }) => ({
      ...row,
      counts: { train, validation, test, excluded },
    })),
  }
}

export function restoreSelection(db: Database, id: string, key: string, origin?: string) {
  return db.transaction(() => {
    const version = db
      .query<{ sourceId: string }, [string]>(
        "SELECT source_id AS sourceId FROM dataset_versions WHERE id=? AND removed=0",
      )
      .get(id)
    if (!version) throw new UserError("未找到该数据集版本。", 404)
    const sourceId = origin ?? version.sourceId
    const members = readMembers(db, id).filter((m) => m.sourceId === sourceId)
    if (!members.length) throw new UserError("此版本没有来自所选目录的电池。", 409)
    if (selection(db, sourceId).summary.key !== key) throw new UserError("当前选择已变化，请重新确认。", 409)
    if (members.some((member) => member.state !== "current"))
      throw new UserError("索引、内容或标签已变化。无法按原版本完整恢复选择。", 409)
    db.run(
      `UPDATE files AS f SET selected=EXISTS(SELECT 1 FROM dataset_members m
      WHERE m.version_id=? AND m.source_id=f.source_id AND m.group_name=f.group_name AND m.name=f.name) WHERE f.source_id=?`,
      [id, sourceId],
    )
    return { sourceId }
  })()
}

export function renameDataset(db: Database, versionId: string, input: Rename) {
  const name = resourceName(input.name)
  return db.transaction(() => {
    const dataset = db
      .query<{ id: string; name: string }, [string]>(
        "SELECT d.id,d.name FROM datasets d JOIN dataset_versions v ON v.dataset_id=d.id WHERE v.id=? AND v.removed=0",
      )
      .get(versionId)
    if (!dataset) throw new UserError("数据集版本已删除。", 404)
    if (dataset.name !== input.previous) throw new UserError("数据集已改名，请刷新后再修改。", 409)
    if (db.query("SELECT 1 FROM datasets WHERE name=? AND id<>?").get(name, dataset.id))
      throw new UserError("已存在同名数据集。", 409)
    db.run("UPDATE datasets SET name=? WHERE id=?", [name, dataset.id])
  })()
}
