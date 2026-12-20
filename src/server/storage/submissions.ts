import type { Database } from "bun:sqlite"
import { parseDocument } from "yaml"

interface Snapshot {
  origin: string
  series: string
  number: number
  archived: number
  name: string | null
  yaml: string
  task: string
}

/**
 * 旧版允许反复提交、提交后继续编辑，甚至只删草稿。保留原草稿和最新匹配的提交，
 * 为其余每组快照补齐独立的实验。运行 ID、原始 YAML、权重引用和目录都保持不变。
 */
export function separateSubmissions(db: Database) {
  const groups = db
    .query<Snapshot, []>(`WITH submissions AS (
      SELECT experiment_id AS origin,coalesce(json_extract(trial,'$.series'),id) AS series,min(number) AS first
      FROM runs GROUP BY 1,2
    )
    SELECT g.origin,g.series,r.number,coalesce(x.archived,1) AS archived,h.name,r.yaml,r.name AS task
    FROM submissions g JOIN runs r ON r.number=g.first LEFT JOIN experiments x ON x.id=g.origin
    LEFT JOIN experiment_revisions h ON h.experiment_id=g.origin AND h.revision=r.revision
    WHERE x.id IS NULL OR x.yaml<>r.yaml OR NOT EXISTS (SELECT 1 FROM experiment_inputs WHERE experiment_id=x.id)
      OR g.first<>(SELECT max(first) FROM submissions WHERE origin=g.origin)`)
    .all()
  const create = db.query(`INSERT INTO experiments(id,name,revision,archived,updated_at,split_id,yaml,model)
    SELECT ?,?,revision,?,created_at,split_id,yaml,json_extract(config,'$.model') FROM runs WHERE number=?`)
  const index = db.query(`INSERT INTO experiment_inputs(experiment_id,kind,source_id,asset_id,clients,component_pins)
    SELECT ?,
      CASE WHEN trial IS NOT NULL THEN 'transfer' WHEN json_array_length(clients)>0 THEN 'federated'
        WHEN json_extract(config,'$.model_asset_id') IS NOT NULL OR json_extract(config,'$.weight_run_id') IS NOT NULL
        THEN 'evaluate' ELSE 'train' END,
      (SELECT id FROM runs WHERE id=coalesce(json_extract(r.config,'$.source_run_id'),json_extract(r.config,'$.weight_run_id'))),
      (SELECT id FROM model_assets WHERE id=json_extract(r.config,'$.model_asset_id')),
      coalesce(json_extract(config,'$.additional_splits'),'[]'),
      coalesce((SELECT component_pins FROM experiment_inputs WHERE experiment_id=r.experiment_id
        AND EXISTS (SELECT 1 FROM experiments WHERE id=r.experiment_id AND yaml=r.yaml)),'{}')
    FROM runs r WHERE number=?`)
  const move = db.query(
    `UPDATE runs SET experiment_id=? WHERE experiment_id=? AND coalesce(json_extract(trial,'$.series'),id)=?`,
  )
  const clients = db.query(`INSERT OR IGNORE INTO client_dependencies(split_id,experiment_id)
    SELECT s.id, i.experiment_id FROM experiment_inputs i, json_each(i.clients) c
      JOIN split_versions s ON s.id=c.value WHERE i.experiment_id=?`)
  for (const row of groups) {
    const id = crypto.randomUUID()
    const name = row.name ?? parseDocument(row.yaml).getIn(["mate", "experiment"])
    create.run(id, typeof name === "string" && name ? name : row.task, row.archived, row.number)
    index.run(id, row.number)
    clients.run(id)
    move.run(id, row.origin, row.series)
  }
}
