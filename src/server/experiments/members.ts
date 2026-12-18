import type { Database } from "bun:sqlite"
import { observationLimit } from "../../contracts/compute/training"
import type { IncludedRole, MemberState, RoleCounts } from "../../contracts/http/datasets"
import type { ExperimentConfig } from "../../contracts/http/experiments"
import { isEvaluation } from "../../contracts/http/experiments"
import type { Participant } from "../../contracts/http/federation"
import { fingerprint } from "../data/catalog"
import { cycleNumberLimit, memberState } from "../data/datasets"
import type { FrozenLabels } from "../data/labels"
import { UserError } from "../errors"

export interface InputCell extends FrozenLabels {
  client?: number
  sourceId: string
  id: string
  liveId: string
  window?: { first: number | null; last: number | null }
  role: IncludedRole
  digest: string
  name: string
  group: string
  eol: number | null
  cellId: string | null
}

type Binding = Omit<Participant, "counts" | "client">
type FileRow = Omit<InputCell, "client" | "window" | "liveId"> & {
  liveId: string | null
  nominalAh: number | null
  state: MemberState
  records: number
  rawLimit: number | null
}

export function snapshot(db: Database, id: string, historical = false) {
  const row = db
    .query<Binding & RoleCounts, [string, number]>(`SELECT s.version AS split,s.id AS splitId,v.id AS versionId,
    v.source_id AS sourceId,coalesce(d.original_name,d.name) AS dataset,v.version,v.signature AS datasetSignature,s.signature AS splitSignature,
    a.train,a.validation,a.test,a.excluded
    FROM split_versions s JOIN dataset_versions v ON s.version_id=v.id JOIN datasets d ON v.dataset_id=d.id
    JOIN split_counts a ON a.split_id=s.id WHERE s.id=? AND (s.removed=0 OR ?=1)`)
    .get(id, Number(historical))
  if (!row) throw new UserError("找不到已保存的划分，请重新选择。", 422)
  const { train, validation, test, excluded, ...ref } = row
  return { ...ref, counts: { train, validation, test, excluded } }
}

/** Fetch only participating rows, in the same order as the saved partition. */
export function partitionRows(db: Database, version: string, split: string, role?: IncludedRole) {
  return db
    .query<FileRow, [string, string, string | null]>(`SELECT m.file_id AS id,m.source_id AS sourceId,f.id AS liveId,
    m.group_name AS "group",m.name,m.digest,m.cycles AS eol,m.label_file AS labelFile,m.raw_label AS rawLabel,m.label_key AS labelKey,a.role, p.nominal_ah AS nominalAh,
    json_extract(p.metadata,'$.cellId') AS cellId,json_extract(p.quality,'$.cycles') AS records,${cycleNumberLimit} AS rawLimit,
    ${memberState} AS state FROM split_members a
    JOIN dataset_members m ON a.version_id=m.version_id AND m.file_id=a.file_id
    JOIN dataset_versions v ON v.id=a.version_id JOIN cell_profiles p ON p.digest=m.digest
    LEFT JOIN files f ON f.source_id=m.source_id AND f.name=m.name AND f.group_name=m.group_name
    LEFT JOIN file_reviews r ON r.file_id=f.id
    WHERE a.version_id=?1 AND a.split_id=?2 AND a.role<>'excluded' AND (?3 IS NULL OR a.role=?3)
    ORDER BY m.group_name,m.name`)
    .all(version, split, role ?? null)
}

export function inputCell(config: ExperimentConfig, member: FileRow): InputCell {
  const { liveId, state, records, rawLimit, nominalAh, eol, ...cell } = member
  if (!liveId || state !== "current")
    throw new UserError(`${cell.name} 的来源、标签或检查状态已变化。请在数据集查看成员状态并核对原始数据。`, 409)
  const inference = isEvaluation(config)
  if ((eol === null && !inference) || config.early_cycles > observationLimit(records, eol, rawLimit))
    throw new UserError(
      `${cell.name} 仅有 ${records} 圈记录，EOL 为 ${eol ?? "未知"}。${rawLimit !== null ? `第 ${rawLimit + 1} 条的原始编号已达到 EOL。` : "观察窗口必须有足够记录，并在已知 EOL 之前结束。"}`,
      422,
    )
  if (!nominalAh || nominalAh <= 0) throw new UserError(`${cell.name} 缺少有效额定容量，无法计算倍率。`, 422)
  return { ...cell, liveId, eol }
}

/** Compute a stable nested subset independent of file order, machine paths or strategy. */
export function trainingSubset(cells: { id: string; digest: string }[], seed: number, limit: number) {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > cells.length)
    throw new UserError(`可用于目标域训练的电芯为 ${cells.length} 块，请减小样本数。`, 422)
  const ranked = cells.map((c) => ({ id: c.id, rank: fingerprint(["batteryland.subset.v1", seed, c.digest]) }))
  ranked.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0))
  return new Set(ranked.slice(0, limit).map((c) => c.id))
}

/** A smaller budget is a prefix of the largest one for a given seed. Always keep the held-out cells. */
export function sampledRows(rows: FileRow[], limit: number, seeds: number[]) {
  const candidates = rows.filter((row) => row.role === "train")
  if (limit === candidates.length) return rows
  const selected = new Set<string>()
  for (const seed of seeds) {
    for (const id of trainingSubset(candidates, seed, limit)) selected.add(id)
  }
  return rows.filter((row) => row.role !== "train" || selected.has(row.id))
}
