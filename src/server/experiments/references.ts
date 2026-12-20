import type { Database } from "bun:sqlite"
import type { ResourceReference } from "../../contracts/compute/references"
import { partitionLabel } from "../../contracts/http/datasets"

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
    .query<{ id: string; name: string; baseline: number }, []>(
      `SELECT r.id,r.name,r.trial IS NULL AND r.clients IS NULL AS baseline
     FROM runs r JOIN experiment_inputs i ON i.experiment_id=r.experiment_id
     WHERE r.state='succeeded' AND r.epoch>0 AND i.kind<>'evaluate' AND coalesce(json_extract(r.trial,'$.method'),'')<>'direct'
     ORDER BY r.number`,
    )
    .all()
  const models = db
    .query<{ id: string; name: string }, []>(
      `SELECT id,display_name AS name FROM model_catalog WHERE state='ready' ORDER BY created_at,id`,
    )
    .all()
  const results: ResourceReference[] = []
  const used = new Set(splits.map((s) => s.binding))
  for (const row of weights) used.add(`runs/${row.id}/checkpoint`)
  for (const row of models) used.add(`models/${row.id}`)
  function add(key: string, name: string, prefix = "", suffix = "", transferSource?: boolean) {
    let label = prefix + name + suffix
    for (let n = 2; label !== key && used.has(label); n++) label = `${prefix}${name}（${n}）${suffix}`
    used.add(label)
    results.push({ key, label, transferSource })
  }
  for (const s of splits) add(s.binding, partitionLabel(s))
  for (const r of weights) add(`runs/${r.id}/checkpoint`, r.name, "runs/", "/checkpoint", !!r.baseline)
  for (const m of models) add(`models/${m.id}`, m.name, "models/")
  return results
}
