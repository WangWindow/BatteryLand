import type { Database } from "bun:sqlite"
import type { DatasetMember, IncludedRole, RoleCounts } from "../../contracts/http/datasets"
import type {
  CreatedMerge,
  CreateMerge,
  MergeConflict,
  MergeInput,
  MergePreview,
  MergeRequest,
} from "../../contracts/http/merge"
import { UserError } from "../errors"
import { createAssignedDataset } from "./assignedDataset"
import { fingerprint } from "./catalog"
import { readMembers } from "./datasets"
import { identities } from "./partitions"
import { readSplit } from "./splits"

type Option = Omit<MergeInput, "counts"> & RoleCounts
export function mergeOptions(db: Database): MergeInput[] {
  return db
    .query<Option, []>(`SELECT s.id,s.version AS split,s.name,s.signature,d.name AS dataset,
   v.id AS versionId,v.version,c.train,c.validation,c.test,c.excluded
   FROM split_versions s JOIN dataset_versions v ON v.id=s.version_id
   JOIN datasets d ON d.id=v.dataset_id JOIN split_counts c ON c.split_id=s.id
   WHERE s.removed=0 AND v.removed=0 AND d.original_name IS NULL
   ORDER BY s.created_at DESC,s.id`)
    .all()
    .map(({ train, validation, test, excluded, ...item }) => ({
      ...item,
      counts: { train, validation, test, excluded },
    }))
}

type Occurrence = { member: DatasetMember; input: MergeInput; role: IncludedRole }

function plan(db: Database, { ids, resolution }: MergeRequest) {
  const options = new Map(mergeOptions(db).map((row) => [row.id, row]))
  const inputs = ids.map((id) => {
    const input = options.get(id)
    if (!input) throw new UserError("有划分已被移除，请重新选择。", 409)
    return input
  })
  const total = inputs.reduce((n, { counts: c }) => n + c.train + c.validation + c.test, 0)
  if (total > 100000) throw new UserError("本次合并超过 100,000 条记录，请分批合并。", 413)
  const sources = new Map<string, DatasetMember[]>()
  const files = new Map<string, [Occurrence, ...Occurrence[]]>()
  const blockers = new Set<string>()
  for (const input of inputs) {
    const split = readSplit(db, input.versionId, input.id)
    const roles = new Map(split.assignments.map((a) => [a.id, a.role]))
    let members = sources.get(input.versionId)
    if (!members) {
      members = readMembers(db, input.versionId)
      sources.set(input.versionId, members)
    }
    for (const member of members) {
      const role = roles.get(member.id)
      if (!role || role === "excluded") continue
      if (member.state !== "current")
        blockers.add(`${input.dataset} 数据版本 ${input.version} 的原始文件或标签已变化，请先核对来源。`)
      const occurrences = files.get(member.id)
      const hit = { member, input, role }
      if (occurrences) occurrences.push(hit)
      else files.set(member.id, [hit])
    }
  }
  const conflicts: MergeConflict[] = []
  const warnings: string[] = []
  let duplicates = 0
  const chosen: Occurrence[] = []
  const counts: RoleCounts = { train: 0, validation: 0, test: 0, excluded: 0 }
  // Exact copies are safe to collapse. A name or cell ID alone does not imply equal signal data.
  for (const family of identities(Array.from(files.values(), (list) => list[0].member))) {
    const hits = family.flatMap((m) => files.get(m.id) ?? [])
    const first = hits[0]
    if (!first) throw new Error("待合并的电池缺少成员记录。")
    const file = first.member
    if (hits.some((item) => item.member.digest !== file.digest || item.member.cycles !== file.cycles)) {
      blockers.add(`${file.group}/${file.name} 对应不同内容或标签，请先核对重名文件和电池编号。`)
      continue
    }
    duplicates += hits.length - 1
    if (hits.some((h) => h.role !== first.role)) {
      // Files and identity families preserve the order of the selected splits.
      conflicts.push({
        file: `${file.group}/${file.name}`,
        origins: hits.map((h) => ({ id: h.input.id, role: h.role })),
        result: resolution === "first" ? first.role : resolution === "omit" ? "excluded" : null,
      })
      if (resolution !== "first") continue
    }
    counts[first.role]++
    chosen.push(first)
  }
  if (!chosen.length && (!conflicts.length || resolution)) blockers.add("没有可纳入的电池。")
  if (chosen.some((c) => c.member.cycles === null) && (counts.train || counts.validation))
    blockers.add("无标签推理分组需要单独合并，不能混入有监督划分。")
  const issues = chosen.filter((c) => c.member.problems > 0).length
  if (issues) warnings.push(`${issues} 块电池有信号核验标记。`)
  const signature = fingerprint([inputs, chosen.map((c) => [c.member.id, c.member.digest, c.role]), resolution])
  const preview: MergePreview = {
    inputs,
    signature,
    counts,
    duplicates,
    conflicts,
    blockers: Array.from(blockers),
    warnings,
  }
  return { chosen, preview }
}

export function previewMerge(db: Database, input: MergeRequest) {
  return plan(db, input).preview
}

/** The new dataset and its manual partition are one transaction. No source cart is modified. */
export function createMerge(db: Database, input: CreateMerge): CreatedMerge {
  return db.transaction(() => {
    const { chosen, preview } = plan(db, input)
    if (preview.conflicts.length && !input.resolution) throw new UserError("请选择用途冲突的处理方式。", 409)
    if (preview.signature !== input.signature) throw new UserError("合并来源已更新，请重新预览。", 409)
    if (preview.blockers[0]) throw new UserError(preview.blockers[0], 409)
    return createAssignedDataset(db, input.name, chosen, preview.inputs)
  })()
}
