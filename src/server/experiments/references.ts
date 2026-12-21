import type { Database } from "bun:sqlite"
import { checkpointPath, onnxPath, type ResourceReference } from "../../contracts/compute/references"
import { partitionLabel } from "../../contracts/http/datasets"
import type { DeploymentTarget } from "../../contracts/http/models"

/** 只读取名称，避免打开编辑器时扫描权重和模型文件。原始引用永远优先。 */
export function references(db: Database): ResourceReference[] {
  const splits = db
    .query<{ dataset: string; splitName: string; version: number; split: number; binding: string }, []>(
      `SELECT d.name AS dataset,v.version,s.name AS splitName,s.version AS split,s.binding
     FROM split_versions s JOIN dataset_versions v ON v.id=s.version_id JOIN datasets d ON d.id=v.dataset_id
     WHERE s.removed=0 AND v.removed=0 ORDER BY s.created_at,s.rowid`,
    )
    .all()
  const weights = db
    .query<{ id: string; name: string; baseline: number; imported: number }, []>(
      `SELECT r.id,r.name,r.trial IS NULL AND r.clients IS NULL AS baseline,0 AS imported
     FROM runs r JOIN experiment_inputs i ON i.experiment_id=r.experiment_id
     WHERE r.state='succeeded' AND r.epoch>0 AND i.kind<>'evaluate' AND coalesce(json_extract(r.trial,'$.method'),'')<>'direct'
     UNION ALL SELECT id,name,1 AS baseline,1 AS imported FROM imported_weights`,
    )
    .all()
  const results: ResourceReference[] = []
  const graphs = db
    .query<{ id: string; name: string; targets: string | null }, []>(
      `SELECT id,display_name AS name,json_extract(manifest,'$.targets') AS targets FROM model_catalog
     WHERE (origin='export' OR inspection IS NOT NULL) AND state='ready' AND json_extract(manifest,'$.jsonInput')=1 ORDER BY created_at,id`,
    )
    .all()
  const used = new Set(splits.map((s) => s.binding))
  for (const row of weights) used.add(checkpointPath(row.id, !!row.imported))
  for (const row of graphs) used.add(onnxPath(row.id))
  function labelFor(key: string, name: string, format = (text: string) => text) {
    let label = format(name)
    for (let n = 2; label !== key && used.has(label); n++) label = format(`${name}（${n}）`)
    used.add(label)
    return label
  }
  for (const s of splits) {
    results.push({ kind: "dataset", key: s.binding, label: labelFor(s.binding, partitionLabel(s)) })
  }
  for (const r of weights) {
    const key = checkpointPath(r.id, !!r.imported)
    results.push({
      kind: "checkpoint",
      key,
      label: labelFor(key, r.name, (name) => checkpointPath(name, !!r.imported)),
      transferSource: !!r.baseline,
    })
  }
  for (const row of graphs) {
    const key = onnxPath(row.id)
    const targets: DeploymentTarget[] = row.targets ? JSON.parse(row.targets) : []
    results.push({ kind: "onnx", key, label: labelFor(key, row.name, onnxPath), targets })
  }
  return results
}
