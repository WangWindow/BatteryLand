import type { Database } from "bun:sqlite"
import { basename } from "node:path"
import { importFiles, type WeightImport } from "../../contracts/http/modelImports"
import type { SourceModel, SourceNetwork } from "../../contracts/http/transfer"
import { UserError } from "../errors"
import { checkedFile } from "../storage/artifacts"
import { assetPath } from "./catalog"

export const publicWeightFiles = [importFiles.weights, importFiles.config, importFiles.scalers] as const
export const weightFiles = [
  ...publicWeightFiles,
  "best_result.json",
  "checkpoint/label_scaler",
  "checkpoint/life_class_scaler",
]

export interface ImportMetadata extends WeightImport {
  epoch: number | null
  labels: SourceModel["labels"]
}
interface ImportRow {
  id: string
  name: string
  number: number
  createdAt: number
  metadata: string
  config: string
}

/** Keep generated scikit-learn objects private, even when serving the original files. */
export function importedModels(db: Database, id?: string): SourceModel[] {
  const rows = db
    .query<ImportRow, [string | null]>(
      "SELECT id,name,number,created_at AS createdAt,config,metadata FROM imported_weights WHERE (?1 IS NULL OR id=?1) ORDER BY number DESC",
    )
    .all(id ?? null)
  return rows.map(({ config, metadata, ...item }) => {
    const { labels, epoch, files, ...details }: ImportMetadata = JSON.parse(metadata)
    const visible = files.filter((file) => publicWeightFiles.some((name) => file.name === name))
    const model = visible.find((file) => file.name === importFiles.weights)
    if (!model) throw new UserError("权重记录不完整，请重新导入。", 409)
    return {
      ...item,
      config: JSON.parse(config) as SourceNetwork,
      labels,
      imported: { ...details, files: visible },
      weights: [{ name: "checkpoint", bytes: model.bytes, digest: model.digest, epoch }],
      dataset: "外部权重",
      splitName: "",
      version: 0,
      split: 0,
    }
  })
}

export function importMetadata(db: Database, id: string) {
  const row = db.query<{ metadata: string }, [string]>("SELECT metadata FROM imported_weights WHERE id=?").get(id)
  return row ? (JSON.parse(row.metadata) as ImportMetadata) : undefined
}

export async function verifyImport(db: Database, dataDir: string, id: string) {
  const metadata = importMetadata(db, id)
  if (!metadata) throw new UserError("导入的权重已删除。", 404)
  const dir = assetPath(dataDir, id)
  for (const file of metadata.files) await checkedFile(dir, file)
  return dir
}

export async function weightFile(db: Database, dataDir: string, id: string, name: string) {
  const source = importedModels(db, id)[0]
  const item = source?.imported?.files.find((f) => basename(f.name) === name)
  if (!item) throw new UserError("没有找到对应的权重文件。", 404)
  return checkedFile(assetPath(dataDir, id), item)
}
