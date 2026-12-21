import type { Database } from "bun:sqlite"
import { join } from "node:path"
import type { CheckpointName, ModelAsset, ModelState, Precision } from "../../contracts/http/models"
import { UserError } from "../errors"
import { checkedFile } from "../storage/artifacts"

type Row = Omit<ModelAsset, "manifest" | "files" | "metrics" | "inspection"> & {
  inspection: string | null
  manifest: string | null
  files: string | null
  metrics: string | null
}

const select = `SELECT a.id,a.name,a.display_name AS displayName,a.origin,a.source_id AS sourceId,a.run_number AS runNumber,a.source_name AS sourceName,a.split_id AS splitId,
  a.checkpoint,a.precision,a.state,a.message,a.created_at AS createdAt,a.finished_at AS finishedAt,
  a.manifest,a.files,a.inspection,a.weight_id AS weightId,
  coalesce((SELECT json_extract(config,'$.metrics') FROM runs WHERE id=a.source_id),
    (SELECT json_extract(config,'$.metrics') FROM imported_weights WHERE id=a.weight_id)) AS metrics FROM model_catalog a`

function decode(row: Row): ModelAsset {
  return {
    ...row,
    inspection: row.inspection ? JSON.parse(row.inspection) : undefined,
    metrics: row.metrics ? JSON.parse(row.metrics) : undefined,
    manifest: row.manifest ? JSON.parse(row.manifest) : null,
    files: row.files ? JSON.parse(row.files) : [],
  }
}

export function listModels(db: Database) {
  return db.query<Row, []>(`${select} ORDER BY a.created_at DESC`).all().map(decode)
}

export function getModel(db: Database, id: string) {
  const row = db.query<Row, [string]>(`${select} WHERE a.id=?`).get(id)
  if (!row) throw new UserError("未找到指定的模型。", 404)
  return decode(row)
}

export function previous(db: Database, signature: string) {
  return db
    .query<{ id: string }, [string]>(
      "SELECT id FROM model_assets WHERE signature=? AND state IN ('queued','preparing','ready')",
    )
    .get(signature)?.id
}

export function queueModel(
  db: Database,
  id: string,
  name: string,
  signature: string,
  run: string,
  checkpoint: CheckpointName,
  precision: Precision,
  imported = false,
) {
  db.run(
    `INSERT INTO model_assets(id,name,signature,origin,source_id,weight_id,checkpoint,precision,state,message,created_at)
    VALUES(?,?,?,?,?,?,?,?,'queued','等待 CPU 资源。',?)`,
    [id, name, signature, "export", imported ? null : run, imported ? run : null, checkpoint, precision, Date.now()],
  )
  return getModel(db, id)
}

export function updateModel(
  db: Database,
  id: string,
  state: ModelState,
  message: string,
  verified?: Pick<ModelAsset, "manifest" | "files">,
) {
  const finished = !["queued", "preparing"].includes(state)
  db.run(
    `UPDATE model_assets SET state=?,message=?,finished_at=?,manifest=?,files=? WHERE id=? AND finished_at IS NULL`,
    [
      state,
      message,
      finished ? Date.now() : null,
      verified ? JSON.stringify(verified.manifest) : null,
      verified ? JSON.stringify(verified.files) : null,
      id,
    ],
  )
}

export function assetPath(dataDir: string, id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new UserError("模型编号无效。")
  return join(dataDir, "models", id)
}

export function assetFile(dataDir: string, asset: ModelAsset, name: string) {
  const item = asset.files.find((f) => f.name === name)
  const retained = asset.state === "failed" && asset.origin === "export" && asset.manifest
  if ((!retained && asset.state !== "ready") || !item) throw new UserError("指定的模型文件不可用。", 404)
  return checkedFile(assetPath(dataDir, asset.id), item)
}
