import type { Database } from "bun:sqlite"
import type { DatasetAttributes, UpdateDatasetNote } from "../../contracts/http/datasets"
import { UserError } from "../errors"

export function updateNote(db: Database, id: string, { previous, note }: UpdateDatasetNote) {
  const result = db.run(
    "UPDATE datasets SET note=? WHERE id=(SELECT dataset_id FROM dataset_versions WHERE id=? AND removed=0) AND note=? AND original_name IS NULL",
    [note.trim(), id, previous],
  )
  if (!result.changes) throw new UserError("数据集已删除或备注已变化，请刷新详情。", 409)
}

/** Fetch only the metadata of the requested version, including files no longer at their original paths. */
export function datasetAttributes(db: Database, id: string): DatasetAttributes {
  const rows = db
    .query<{ digest: string; metadata: string }, [string]>(`SELECT DISTINCT p.digest,p.metadata
   FROM dataset_members m JOIN dataset_versions v ON m.version_id=v.id JOIN cell_profiles p ON p.digest=m.digest
   WHERE v.id=? AND v.removed=0`)
    .all(id)
  if (!rows.length) throw new UserError("未找到该数据集版本。", 404)
  return Object.fromEntries(rows.map((r) => [r.digest, JSON.parse(r.metadata)]))
}
