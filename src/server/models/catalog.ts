import type { Database } from "bun:sqlite"
import { join } from "node:path"
import type { InferenceConfig } from "../../contracts/http/experiments"
import type { ExportOptions, ModelAsset, ModelState } from "../../contracts/http/models"
import { UserError } from "../errors"
import { checkedFile } from "../storage/artifacts"

type Row = Omit<ModelAsset, "manifest" | "files"> & { manifest: string | null; files: string | null }

const select = `SELECT a.id,a.name,a.display_name AS displayName,a.origin,a.source_id AS sourceId,a.run_number AS runNumber,a.source_name AS sourceName,a.split_id AS splitId,
  a.checkpoint,a.precision,a.state,a.message,a.created_at AS createdAt,a.finished_at AS finishedAt,
  a.manifest,a.files FROM model_catalog a`

function decode(row: Row): ModelAsset {
  return {
    ...row,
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
  run?: string,
  checkpoint?: ExportOptions["checkpoint"],
  precision?: ExportOptions["precision"],
) {
  db.run(
    `INSERT INTO model_assets(id,name,signature,origin,source_id,checkpoint,precision,state,message,created_at)
    VALUES(?,?,?,?,?,?,?,'queued','等待 CPU 资源。',?)`,
    [id, name, signature, run ? "export" : "upload", run ?? null, checkpoint ?? null, precision ?? null, Date.now()],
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
  if (asset.state !== "ready" || !item) throw new UserError("指定的模型文件不可用。", 404)
  return checkedFile(assetPath(dataDir, asset.id), item)
}
export function resolveAsset(db: Database, config: InferenceConfig) {
  const asset = getModel(db, config.model_asset_id)
  const info = asset.manifest
  if (asset.state !== "ready" || !info || info.modelSha256 !== config.model_sha256)
    throw new UserError("ONNX 模型不可用或与配置中的摘要不符，请重新选择。", 409)
  if (config.early_cycles !== info.shape[1] || config.points_per_cycle !== info.shape[3])
    throw new UserError(
      `ONNX 模型需要 float32 [${info.shape.join(", ")}]，当前配置为 [1, ${config.early_cycles}, 3, ${config.points_per_cycle}]。请核对 early_cycles 和 points_per_cycle。`,
      422,
    )
  return asset
}
