import type { Database } from "bun:sqlite"
import { join } from "node:path"
import { embeddingModels, supportsEmbedding } from "../../contracts/compute/components/catalog"
import { baseline, modelParameters } from "../../contracts/compute/components/templates"
import { partitionLabel, type Role, roleLabels } from "../../contracts/http/datasets"
import type { StudyGroup, StudyPlan, StudySpec } from "../../contracts/http/studies"
import type { SourceNetwork } from "../../contracts/http/transfer"
import { registry } from "../components/catalog"
import { fingerprint } from "../data/catalog"
import { UserError } from "../errors"
import { trainedModels } from "../models/checkpoints"
import { verifyImport } from "../models/imported"
import { modelSection } from "../runs/outcome"
import { runDirectory } from "../storage/artifacts"
import type { FeatureCache } from "../storage/features"

interface Option extends StudyGroup {
  id: string
  group?: string
  role?: Role
}
type Row = Omit<Option, "category" | "key">
export interface StudyFile {
  sourceId: string
  id: string
  name: string
  bytes: number
  digest: string | null
  key: string
  source: boolean
}
export interface Inputs {
  files: StudyFile[]
  groups: StudyGroup[]
  architecture?: SourceNetwork
  /** 模型特征的来源：deeplatform 的模型结构和实验目录里的权重。 */
  embedding?: { model: { type: string; params: Record<string, unknown> }; checkpoint: string | null }
}

export function options(db: Database): Option[] {
  const folders = db
    .query<
      Row,
      []
    >(`SELECT f.source_id AS id,f.group_name AS "group",s.name||' / '||f.group_name AS name,count(*) AS count
   FROM files f JOIN sources s ON f.source_id=s.id WHERE s.issue IS NULL
   GROUP BY f.source_id,f.group_name ORDER BY name COLLATE NOCASE`)
    .all()
  const versions = db
    .query<Row, []>(`SELECT v.id, d.name || ' · 数据版本 '||v.version AS name,count(*) AS count
   FROM dataset_versions v JOIN datasets d ON v.dataset_id=d.id JOIN dataset_members m ON m.version_id=v.id
   WHERE v.removed=0 AND d.original_name IS NULL GROUP BY v.id ORDER BY v.created_at DESC`)
    .all()
  const splits = db
    .query<
      { id: string; dataset: string; version: number; split: number; splitName: string; role: Role; count: number },
      []
    >(`SELECT s.id,d.name AS dataset,v.version,s.version AS split,s.name AS splitName,sm.role,count(*) AS count
   FROM split_versions s JOIN dataset_versions v ON s.version_id=v.id JOIN datasets d ON d.id=v.dataset_id
   JOIN split_members sm ON s.id=sm.split_id
   WHERE s.removed=0 AND v.removed=0 AND d.original_name IS NULL AND sm.role<>'excluded'
   GROUP BY s.id,sm.role ORDER BY s.created_at DESC,sm.role DESC`)
    .all()
    .map((row) => ({
      id: row.id,
      name: `${partitionLabel(row)} · ${roleLabels[row.role]}`,
      role: row.role,
      count: row.count,
    }))
  function group(category: Option["category"], rows: Row[]): Option[] {
    return rows.map((row) => ({ ...row, category, key: fingerprint([category, row.id, row.group ?? row.role]) }))
  }
  return [...group("folder", folders), ...group("version", versions), ...group("split", splits)]
}

export const describe = ({ key, name, count, category }: Option): StudyGroup => ({ key, name, count, category })

function members(db: Database, item: Option) {
  const from =
    item.category === "folder"
      ? "files f"
      : item.category === "version"
        ? "dataset_members m JOIN files f ON f.id=m.file_id"
        : "split_members sm JOIN dataset_members m ON m.version_id=sm.version_id AND m.file_id=sm.file_id JOIN files f ON f.id=m.file_id"
  const where =
    item.category === "folder"
      ? "f.source_id=?1 AND f.group_name=?2"
      : item.category === "version"
        ? "m.version_id=?1 AND ?2 IS NULL"
        : "sm.split_id=?1 AND sm.role=?2"
  const digest = item.category === "folder" ? "coalesce(r.digest,c.digest)" : "m.digest"
  const files = db
    .query<Omit<StudyFile, "source" | "key">, [string, string | null]>(
      `SELECT f.id,f.source_id AS sourceId,f.name,f.bytes,${digest} AS digest FROM ${from}
   JOIN sources s ON s.id=f.source_id LEFT JOIN file_reviews r ON r.file_id=f.id LEFT JOIN study_digests c ON c.file_id=f.id
   WHERE ${where} AND s.issue IS NULL ORDER BY f.group_name,f.name,f.id`,
    )
    .all(item.id, item.group ?? item.role ?? null)
  if (files.length !== item.count)
    throw new UserError(`${item.name} 有文件已移除或不可读。请刷新数据源，或改选可用的版本。`, 409)
  return files
}

async function network(
  db: Database,
  dataDir: string,
  spec: StudySpec,
): Promise<{
  architecture?: SourceNetwork
  network?: string
  embedding?: Inputs["embedding"]
}> {
  if (spec.space === "physical") return {}
  const catalog = registry(db)
  const ref = spec.weights
  if (spec.random && ref) throw new UserError("请选择一份已登记的权重或一种随机初始化网络。", 422)
  if (spec.random) {
    if (!embeddingModels(catalog).includes(spec.random)) throw new UserError("请选择已启用且支持循环表示的网络。", 422)
    const config = baseline(spec.random)
    return {
      architecture: config,
      network: `${spec.random} · 随机初始化 · 种子 ${spec.seed}`,
      embedding: { model: { type: spec.random, params: modelParameters(config, catalog) }, checkpoint: null },
    }
  }
  if (!ref) throw new UserError("请选择权重或随机初始化网络。", 422)
  const origin = (await trainedModels(db, dataDir, ref.id))[0]
  if (!origin?.weights.some((w) => w.name === ref.checkpoint && w.digest === ref.digest))
    throw new UserError("未找到对应权重及版本，请重新选择。", 422)
  if (!supportsEmbedding(origin.config, catalog)) throw new UserError("请选择已启用且支持循环表示的模型权重。", 422)
  const dir = origin.imported ? await verifyImport(db, dataDir, origin.id) : runDirectory(dataDir, origin.id)
  return {
    architecture: origin.config,
    network: `${origin.config.model} · ${origin.name} · ${ref.checkpoint}`,
    embedding: {
      model: await modelSection(dir, origin.config),
      checkpoint: join(dir, "checkpoint", "model.safetensors"),
    },
  }
}

/** A new seed matters only to random model parameters and display sampling. */
export function cacheKey(spec: StudySpec, digest: string, name: string) {
  if (spec.space === "physical") return fingerprint(["study.v1", digest, "physical.v4", spec.stride, spec.limit])
  const model = spec.random ? [spec.random, spec.seed] : spec.weights?.digest
  return fingerprint(["study.viq.v3", digest, name, model, spec.stride, spec.limit])
}

export async function plan(
  db: Database,
  dataDir: string,
  cache: FeatureCache,
  spec: StudySpec,
): Promise<{ summary: StudyPlan; inputs: Inputs }> {
  if (spec.pool === 1) throw new UserError("池化维度应为 0 或至少 2。")
  const groups = options(db)
  const { architecture, network: label, embedding } = await network(db, dataDir, spec)
  const inputs: Inputs = { groups: [], files: [], architecture, embedding }
  const summary: StudyPlan = {
    groups: [],
    bytes: 0,
    count: 0,
    cached: 0,
    duplicates: 0,
    key: "",
    sources: 0,
    targets: 0,
    network: label,
  }
  const seen = new Map<string, boolean>()
  for (const key of [...spec.sources, ...spec.targets]) {
    if (spec.sources.includes(key) && spec.targets.includes(key))
      throw new UserError("同一分组不能同时作为源域和目标域。", 422)
    const item = groups.find((g) => g.key === key)
    if (!item) throw new UserError("数据分组已变化，请刷新后重新选择。", 409)
    const source = spec.sources.includes(key)
    let cached = 0
    const start = inputs.files.length
    for (const file of members(db, item)) {
      const identity = file.digest ?? file.id
      if (seen.has(identity)) {
        if (seen.get(identity) !== source)
          throw new UserError(`源域和目标域含相同内容的电池 ${file.name}，请调整分组。`, 422)
        summary.duplicates++
        continue
      }
      seen.set(identity, source)
      inputs.files.push({ ...file, key, source })
      if (file.digest && cache.has(cacheKey(spec, file.digest, file.name))) cached++
      summary.bytes += file.bytes
    }
    const group = { ...describe(item), count: inputs.files.length - start }
    if (!group.count) continue
    inputs.groups.push(group)
    summary.groups.push({ ...group, cached })
    summary.cached += cached
    if (source) summary.sources += group.count
    else summary.targets += group.count
  }
  summary.count = inputs.files.length
  if (!summary.sources || !summary.targets) throw new UserError("源域和目标域都至少需要一块有效电池。", 422)
  if (summary.count > 10000) throw new UserError("单次分析最多选择 10,000 块电池，请拆分数据集。", 422)
  summary.key = fingerprint([spec, inputs])
  return { summary, inputs }
}
