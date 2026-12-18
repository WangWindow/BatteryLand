import type { Database } from "bun:sqlite"
import type { ModelState } from "../../contracts/http/models"
import type { SourceModel, WeightRef } from "../../contracts/http/transfer"
import type {
  SourceNetwork,
  UpdateWeight,
  UploadWeight,
  WeightMetadata,
  WeightReferences,
} from "../../contracts/http/weights"
import { fingerprint } from "../data/catalog"
import { resourceName } from "../data/datasets"
import { UserError } from "../errors"

type Entry = {
  id: string
  name: string
  number: number
  config: string
  checkpoint: string | null
  dataset?: string
  version?: number
  split?: number
} & Omit<WeightMetadata, "key">
export type RegisteredWeight = SourceModel & { external: WeightMetadata }

export function registeredWeights(db: Database, id?: string, includeInactive = false): RegisteredWeight[] {
  const rows = db
    .query<Entry, [string | null, number]>(`SELECT w.id,w.name,w.number,w.config,w.checkpoint,w.note,w.filename AS file,
  w.digest,w.bytes,w.created_at AS createdAt,w.state,w.message,w.normalization,w.mean,w.scale,
  w.source_id AS origin,r.number AS runNumber,d.name AS dataset,v.version,s.version AS split
  FROM weight_assets w LEFT JOIN runs r ON r.id=w.source_id LEFT JOIN split_versions s ON s.id=r.split_id
   LEFT JOIN dataset_versions v ON v.id=s.version_id LEFT JOIN datasets d ON d.id=v.dataset_id
  WHERE (?1 IS NULL OR w.id=?1) AND (w.state='ready' OR ?2=1) ORDER BY w.number DESC`)
    .all(id ?? null, Number(includeInactive))
  return rows.map(({ id, number, name, config, checkpoint, dataset, version, split, ...entry }) => ({
    id,
    number,
    name,
    config: JSON.parse(config),
    weights: checkpoint ? [JSON.parse(checkpoint)] : [],
    dataset: dataset ?? "外部上传",
    version: version ?? 0,
    split: split ?? 0,
    external: { ...entry, key: fingerprint([id, name, entry]) },
  }))
}

export function registeredWeight(db: Database, id: string) {
  const item = registeredWeights(db, id, true)[0]
  if (!item) throw new UserError("找不到该上传权重。", 404)
  return item
}

function unique(db: Database, title: string, id?: string) {
  const name = resourceName(title)
  if (db.query("SELECT 1 FROM weight_assets WHERE name=? AND id<>?").get(name, id ?? ""))
    throw new UserError("已存在同名权重，请更换名称。", 409)
  return name
}

export function addWeight(
  db: Database,
  id: string,
  input: UploadWeight,
  file: string,
  bytes: number,
  digest: string,
  config: SourceNetwork,
) {
  const name = unique(db, input.name)
  db.run(
    `INSERT INTO weight_assets (id,name,note,config,source_id,filename,digest,bytes,normalization,mean,scale,state,message,created_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,'queued','等待 CUDA 权重检查。',?)`,
    [
      id,
      name,
      input.note.trim(),
      JSON.stringify(config),
      input.origin ?? null,
      file,
      digest,
      bytes,
      input.normalization,
      input.mean ?? null,
      input.scale ?? null,
      Date.now(),
    ],
  )
  return registeredWeight(db, id)
}

export function finishWeight(
  db: Database,
  id: string,
  state: Exclude<ModelState, "preparing" | "queued">,
  message: string,
  checked?: {
    weight: WeightRef
    mean?: number
    scale?: number
  },
) {
  db.run(
    "UPDATE weight_assets SET state=?,message=?,finished_at=?,checkpoint=?,mean=?,scale=? WHERE id=? AND finished_at IS NULL",
    [
      state,
      message,
      Date.now(),
      checked ? JSON.stringify(checked.weight) : null,
      checked?.mean ?? null,
      checked?.scale ?? null,
      id,
    ],
  )
}

export function editWeight(db: Database, id: string, input: UpdateWeight) {
  const { external } = registeredWeight(db, id)
  if (external.key !== input.key) throw new UserError("权重信息已变化，请刷新后重试。", 409)
  db.run("UPDATE weight_assets SET name=?,note=? WHERE id=?", [unique(db, input.name, id), input.note.trim(), id])
}

export function references(db: Database, id: string): WeightReferences {
  const weight = registeredWeight(db, id)
  const experiments = db
    .query<{ id: string; name: string }, [string]>(
      "SELECT e.id,e.name FROM experiments e JOIN experiment_inputs i ON i.experiment_id=e.id WHERE i.weight_id=? ORDER BY e.name",
    )
    .all(id)
  const runs = db
    .query<{ id: string; name: string; number: number }, [string]>(
      "SELECT id,name,number FROM runs WHERE json_extract(config,'$.source_run_id')=?1 OR json_extract(config,'$.weight_run_id')=?1 ORDER BY number DESC",
    )
    .all(id)
  return { experiments, runs, key: fingerprint([weight.external.key, experiments, runs]) }
}

export function removeWeight(db: Database, id: string, key: string) {
  const refs = references(db, id)
  if (refs.key !== key) throw new UserError("权重信息或引用已变化，请重新核对。", 409)
  if (refs.experiments.length || refs.runs.length) throw new UserError("请先解除实验和运行的权重引用。", 409)
  if (!db.run("DELETE FROM weight_assets WHERE id=? AND finished_at IS NOT NULL", [id]).changes)
    throw new UserError("权重仍在检查中，请先停止。", 409)
  db.run("INSERT INTO pending_removals VALUES('weight',?)", [id])
}
