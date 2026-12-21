import type { Database } from "bun:sqlite"
import { partitionLabel } from "../../contracts/http/datasets"
import type { Removal } from "../../contracts/http/removal"
import { UserError } from "../errors"
import { type Dependency, removalUsage } from "../storage/removal"
import { fingerprint } from "./catalog"

type Selection = { version: string; split?: string } | { dataset: string }
interface Target {
  parent: string
  name: string
  version: number
  versionId: string
  signature: string
}

function resolve(db: Database, selection: Selection) {
  const group = "dataset" in selection
  const id = group ? selection.dataset : selection.version
  const versions = db
    .query<Target, [string]>(`SELECT d.id AS parent,d.name,v.id AS versionId,v.version,v.signature
    FROM dataset_versions v JOIN datasets d ON d.id=v.dataset_id
    WHERE v.removed=0 AND ${group ? "v.dataset_id" : "v.id"}=? ORDER BY v.version`)
    .all(id)
  const first = versions[0]
  if (!first) throw new UserError("数据集或版本已经删除。", 404)
  const split = group ? null : (selection.split ?? null)
  const splits = db
    .query<{ id: string; name: string; version: number; signature: string }, [string, string | null]>(
      `SELECT id,name,version,signature FROM split_versions
     WHERE removed=0 AND version_id IN (SELECT value FROM json_each(?1)) AND (?2 IS NULL OR id=?2) ORDER BY id`,
    )
    .all(JSON.stringify(versions.map((v) => v.versionId)), split)
  const item = splits[0]
  if (split && !item) throw new UserError("未找到此版本下的划分。", 404)
  const name =
    split && item
      ? partitionLabel({ dataset: first.name, split: item.version, splitName: item.name, version: first.version })
      : group
        ? first.name
        : `${first.name} · 数据版本 ${first.version}`
  return { first, versions, splits, name, split }
}

export function dataRemoval(db: Database, selection: Selection) {
  const target = resolve(db, selection)
  const { first, versions, splits, name, split } = target
  const ids = JSON.stringify(splits.map((s) => s.id))
  const dependencies = db
    .query<Dependency, [string]>(`WITH selected AS (SELECT value FROM json_each(?1))
    SELECT DISTINCT 'experiment' AS kind,e.id,e.name,
      coalesce((SELECT min(created_at) FROM runs WHERE experiment_id=e.id),e.updated_at) AS at,e.archived
      FROM experiments e JOIN experiment_splits i ON e.id=i.experiment_id
      WHERE i.split_id IN selected
    UNION ALL SELECT 'analysis',id,'进行中的域诊断',created_at,0 FROM domain_analyses
      WHERE split_id IN selected AND state IN ('queued','preparing')
    ORDER BY 1,4 DESC,2`)
    .all(ids)
  const retained = db
    .query<{ id: string }, [string]>(`WITH selected AS (SELECT value FROM json_each(?1))
    SELECT split_id AS id FROM experiment_revisions WHERE split_id IN selected
    UNION SELECT split_id FROM client_dependencies WHERE split_id IN selected
    UNION SELECT split_id FROM run_splits WHERE split_id IN selected
    UNION SELECT split_id FROM domain_analyses WHERE split_id IN selected
    UNION SELECT source_split_id FROM experiment_inputs WHERE source_split_id IN selected ORDER BY id`)
    .all(ids)
  const effects = [
    split ? "移除此划分。保留数据集和其他划分。" : `移除 ${versions.length} 个数据版本和 ${splits.length} 个划分。`,
    "原始电池文件、分析索引和购物车不受影响。",
  ]
  if (retained.length)
    effects.push(`历史修订、运行或诊断仍需 ${retained.length} 个划分的成员快照。快照只用于追溯，不再列入新实验的选择。`)
  const preview: Removal = {
    name,
    effects,
    ...removalUsage(dependencies),
    key: fingerprint([selection, versions, splits, dependencies, retained]),
  }
  return {
    preview,
    remove(key: string) {
      const oldKey = split ? splits[0]?.signature : !splits.length && "version" in selection ? first.signature : null
      if (key !== preview.key && (key !== oldKey || retained.length))
        throw new UserError("待删除的内容或引用已变化，请重新确认。", 409)
      if (preview.blocked.length)
        throw new UserError(`仍被「${preview.blocked[0]?.name}」使用。请更换划分、归档实验或等待任务结束。`, 409)
      db.run("UPDATE split_versions SET removed=1 WHERE id IN (SELECT value FROM json_each(?))", [ids])
      if (!split) {
        db.run("UPDATE dataset_versions SET removed=1 WHERE id IN (SELECT value FROM json_each(?))", [
          JSON.stringify(versions.map((v) => v.versionId)),
        ])
        // Release the public name while retaining the original label for run snapshots.
        db.run(
          `UPDATE datasets SET original_name=name,name='removed/'||id WHERE id=?1
        AND NOT EXISTS(SELECT 1 FROM dataset_versions WHERE dataset_id=?1 AND removed=0)`,
          [first.parent],
        )
      }
      releaseSnapshots(db)
      return preview.name
    },
  }
}

/** Drop only snapshots no longer required for lineage or a historical revision. */
export function releaseSnapshots(db: Database) {
  const unused = db
    .query<{ id: string }, []>(`SELECT s.id FROM split_versions s JOIN split_access u ON u.id=s.id
    WHERE s.removed=1 AND u.retained=0`)
    .all()
  if (unused.length) {
    const ids = JSON.stringify(unused.map((s) => s.id))
    db.run("DELETE FROM split_members WHERE split_id IN (SELECT value FROM json_each(?))", [ids])
    db.run("DELETE FROM split_counts WHERE split_id IN (SELECT value FROM json_each(?))", [ids])
    db.run("DELETE FROM split_versions WHERE id IN (SELECT value FROM json_each(?))", [ids])
  }
  db.run(`DELETE FROM dataset_members WHERE version_id IN (SELECT id FROM dataset_versions v WHERE removed=1
    AND NOT EXISTS (SELECT 1 FROM split_versions s WHERE s.version_id=v.id))`)
  db.run(
    `DELETE FROM dataset_versions WHERE removed=1 AND NOT EXISTS (SELECT 1 FROM split_versions WHERE version_id=dataset_versions.id)`,
  )
  db.run(
    `DELETE FROM datasets WHERE original_name IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dataset_versions WHERE dataset_id=datasets.id)`,
  )
}
