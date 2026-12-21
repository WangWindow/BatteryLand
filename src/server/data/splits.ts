import type { Database } from "bun:sqlite"
import type {
  Assignment,
  Rename,
  SavedVersion,
  SaveSplit,
  SplitPreview,
  SplitVersion,
  UpdateSplit,
  VersionRef,
} from "../../contracts/http/datasets"
import { splitUsage } from "../../contracts/http/datasets"
import { UserError } from "../errors"
import { nextBinding } from "./binding"
import { readMembers, resourceName } from "./datasets"
import { partition, roleCounts } from "./partitions"

interface Editing {
  id: string
  previous: string
}

function editable(db: Database, version: string, { id, previous }: Editing) {
  const row = db
    .query<
      Pick<SplitVersion, "version" | "name" | "signature" | "experiments" | "analyses" | "runs" | "retained">,
      [string, string]
    >(
      "SELECT s.version,s.name,s.signature,u.* FROM split_versions s JOIN split_access u ON u.id=s.id WHERE s.version_id=? AND s.id=? AND s.removed=0",
    )
    .get(version, id)
  if (!row) throw new UserError("该划分不属于此数据集版本。", 404)
  if (row.signature !== previous) throw new UserError("划分已经变化，请重新载入再修改。", 409)
  const usage = splitUsage(row)
  if (usage) throw new UserError(`此划分被 ${usage} 引用。请复制后修改。`, 409)
  return row
}

function clearMembers(db: Database, id: string) {
  db.run("DELETE FROM split_members WHERE split_id=?", [id])
  db.run("DELETE FROM split_counts WHERE split_id=?", [id])
}

export function renameSplit(db: Database, version: string, id: string, input: Rename) {
  const name = resourceName(input.name)
  db.transaction(() => {
    if (
      db
        .query("SELECT 1 FROM split_versions WHERE version_id=? AND name=? COLLATE NOCASE AND id<>? AND removed=0")
        .get(version, name, id)
    )
      throw new UserError("此版本已有同名划分。", 409)
    if (
      !db.run("UPDATE split_versions SET name=? WHERE version_id=? AND id=? AND name=? AND removed=0", [
        name,
        version,
        id,
        input.previous,
      ]).changes
    )
      throw new UserError("该划分已改名或删除，请刷新后再修改。", 409)
  })()
}

export function updateSplit(db: Database, version: string, id: string, input: UpdateSplit) {
  return saveSplit(db, version, input, { id, previous: input.previous })
}

export function saveSplit(db: Database, versionId: string, input: SaveSplit, edit?: Editing): SavedVersion {
  return db.transaction(() => {
    if (!db.query("SELECT 1 FROM dataset_versions WHERE id=? AND removed=0").get(versionId))
      throw new UserError("数据集版本已被删除。", 409)
    const result = partition(versionId, readMembers(db, versionId), input.parameters)
    if (result.signature !== input.signature) throw new UserError("预览已变化，请重新确认划分。", 409)
    if (result.blockers[0]) throw new UserError(result.blockers[0], 422)
    const current = edit && editable(db, versionId, edit)
    const name = input.name === undefined ? (current?.name ?? "") : resourceName(input.name)
    const previous = db
      .query<VersionRef & { signature: string }, [string, string, string]>(
        `SELECT id,version,signature FROM split_versions
       WHERE version_id=? AND name=? COLLATE NOCASE AND removed=0 AND (name<>'' OR signature=?)`,
      )
      .get(versionId, name, result.signature)
    if (previous && previous.id !== edit?.id && (edit || previous.signature !== result.signature))
      throw new UserError(`已存在名为「${name || "默认划分"}」的划分，请使用其他名称。`, 409)
    // Preserve the old binding and roles when a saved experiment still needs the snapshot.
    const replace = current?.retained && current.signature !== result.signature
    const id = edit && !replace ? edit.id : crypto.randomUUID()
    let version: number
    if (edit && current && !replace) {
      version = current.version
      if (name) db.run("UPDATE split_versions SET name=? WHERE id=?", [name, id])
      if (edit.previous === result.signature) return { id, version, reused: true }
      clearMembers(db, id)
      db.run("UPDATE split_versions SET parameters=?,signature=? WHERE id=?", [
        JSON.stringify(result.parameters),
        result.signature,
        id,
      ])
    } else {
      if (edit) db.run("UPDATE split_versions SET removed=1 WHERE id=?", [edit.id])
      else if (previous) return { id: previous.id, version: previous.version, reused: true }
      const allocated = db
        .query<{ version: number }, [string]>(
          "UPDATE dataset_versions SET last_split=last_split+1 WHERE id=? RETURNING last_split AS version",
        )
        .get(versionId)
      if (!allocated) throw new UserError("数据集版本已被删除。", 409)
      version = allocated.version
      const dataset = db
        .query<{ name: string; version: number }, [string]>(
          "SELECT d.name,v.version FROM dataset_versions v JOIN datasets d ON d.id=v.dataset_id WHERE v.id=?",
        )
        .get(versionId)
      if (!dataset) throw new UserError("数据集版本已被删除。", 409)
      db.run(
        `INSERT INTO split_versions(id,version_id,version,created_at,parameters,signature,name,binding)
        VALUES(?,?,?,?,?,?,?,?)`,
        [
          id,
          versionId,
          version,
          Date.now(),
          JSON.stringify(result.parameters),
          result.signature,
          name,
          nextBinding(db, dataset.name, dataset.version, version),
        ],
      )
    }
    const save = db.query(
      "INSERT INTO split_members(split_id,version_id,file_id,role,reason,group_key) VALUES (?,?,?,?,?,?)",
    )
    for (const assignment of result.assignments) {
      save.run(id, versionId, assignment.id, assignment.role, assignment.reason, assignment.groupKey)
    }
    const { train, validation, test, excluded } = result.counts
    db.run("INSERT INTO split_counts(split_id,train,validation,test,excluded) VALUES(?,?,?,?,?)", [
      id,
      train,
      validation,
      test,
      excluded,
    ])
    return { id, version, reused: false }
  })()
}

/** Replay stored roles, never regenerate a historical partition using today's algorithm. */
export function readSplit(db: Database, versionId: string, id: string): SplitPreview {
  const row = db
    .query<{ parameters: string; signature: string }, [string, string]>(
      "SELECT parameters,signature FROM split_versions WHERE version_id=? AND id=? AND removed=0",
    )
    .get(versionId, id)
  if (!row) throw new UserError("该划分不属于当前数据集版本。", 404)
  const assignments = db
    .query<Assignment, [string]>(`SELECT s.file_id AS id,s.role,s.reason,s.group_key AS groupKey
    FROM split_members s JOIN dataset_members m ON m.file_id=s.file_id AND m.version_id=s.version_id
    WHERE s.split_id=? ORDER BY m.group_name,m.name`)
    .all(id)
  return {
    parameters: JSON.parse(row.parameters),
    signature: row.signature,
    assignments,
    counts: roleCounts(assignments),
    blockers: [],
    warnings: [],
  }
}
