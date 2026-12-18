import type { Database } from "bun:sqlite"
import type { Revision } from "../../contracts/http/experiments"
import { UserError } from "../errors"

/** Keep YAML out of the selector and fetch only the chosen revision. */
export function revisions(db: Database, id: string) {
  const items = db
    .query<Revision, [string]>(`SELECT h.revision,h.name,h.action,h.model,h.recorded_at AS at,
      coalesce(d.original_name,d.name) AS dataset, v.version,s.version AS split,count(r.id) AS runs,
      (SELECT id FROM runs WHERE experiment_id=h.experiment_id AND revision=h.revision ORDER BY number DESC LIMIT 1) AS runId,
      max(r.number) AS runNumber
    FROM experiment_revisions h JOIN split_versions s ON h.split_id=s.id
    JOIN dataset_versions v ON v.id=s.version_id JOIN datasets d ON d.id=v.dataset_id
    LEFT JOIN runs r ON r.experiment_id=h.experiment_id AND r.revision=h.revision
    WHERE h.experiment_id=? GROUP BY h.revision ORDER BY h.revision DESC`)
    .all(id)
  if (!items.length) throw new UserError("找不到实验的修订记录。", 404)
  return items
}

export function revisionText(db: Database, id: string, revision: number) {
  if (!Number.isSafeInteger(revision) || revision < 1) throw new UserError("无效的实验修订号。")
  const row = db
    .query<{ yaml: string }, [string, number]>(
      "SELECT yaml FROM experiment_revisions WHERE experiment_id=? AND revision=?",
    )
    .get(id, revision)
  if (!row) throw new UserError("没有保留该次修订的配置。", 404)
  return row
}
