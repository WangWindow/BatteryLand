import type { Database } from "bun:sqlite"
import type { DatasetMember, RoleCounts } from "../../contracts/http/datasets"
import type { CreateImport, ImportIssue, ImportPreview, ImportRequest } from "../../contracts/http/splitImport"
import { UserError } from "../errors"
import { type AssignedMember, assignedParameters, createAssignedDataset } from "./assignedDataset"
import { fingerprint } from "./catalog"
import { profileFields } from "./datasets"
import { partition } from "./partitions"

type Candidate = Omit<DatasetMember, "digest" | "unreadableSignal" | "state"> & {
  digest: string | null
  unreadableSignal: number | null
  modifiedAt: number
  issue: string | null
}

function candidates(db: Database, names: Set<string>) {
  // A manifest can only select files in the catalog. Never resolve paths supplied by a client.
  const rows = db
    .query<Candidate, [string]>(`WITH m AS (
   SELECT f.*,f.id AS file_id,r.digest,r.error FROM files f LEFT JOIN file_reviews r ON r.file_id=f.id
   WHERE f.name IN (SELECT value FROM json_each(?))
  ) SELECT ${profileFields},m.modified_at AS modifiedAt,s.name AS sourceName,
  CASE WHEN s.issue IS NOT NULL THEN '来源不可用' WHEN m.error IS NOT NULL THEN '索引读取失败'
   WHEN m.digest IS NULL THEN '尚未建立索引' END AS issue
  FROM m JOIN sources s ON s.id=m.source_id LEFT JOIN cell_profiles p ON p.digest=m.digest
  ORDER BY s.name,m.group_name,m.name`)
    .all(JSON.stringify([...names]))
  const index = new Map<string, Candidate[]>()
  for (const row of rows) {
    const group = index.get(row.name) ?? []
    group.push(row)
    index.set(row.name, group)
  }
  return index
}

/** 电芯对指定用途是否可用：信号可读，有监督的划分还要有有效的寿命标签。 */
function unusable(member: Candidate, role: ImportRequest["entries"][number]["role"], supervised: boolean) {
  if (role === "excluded") return
  if (member.unreadableSignal) return "信号不可用"
  if (supervised && member.cycles === null) return "没有有效寿命标签"
}

/** 超过 5 项时只列前 5 项并给出总数。 */
function listed(names: string[], count: string) {
  const few = names.slice(0, 5).join("、")
  return names.length > 5 ? `${count}（${few} 等）` : few
}

function plan(db: Database, input: ImportRequest) {
  const { entries, inference } = input
  const files = candidates(db, new Set(entries.map((e) => e.file)))
  const issues: ImportIssue[] = []
  const chosen: AssignedMember[] = []
  const skipped = new Map<string, string[]>()
  const replaced: string[] = []
  const used = new Set<string>()
  const supervised = entries.some((e) => e.role === "train" || e.role === "validation")
  let choices = 0
  for (const [index, { file, role, selected }] of entries.entries()) {
    const matches = files.get(file) ?? []
    choices += matches.length
    if (choices > 200000) throw new UserError("同名候选过多，请拆分清单后再试。", 413)
    const options = matches.map((m) => ({
      id: m.id,
      sourceId: m.sourceId,
      source: m.sourceName,
      path: `${m.group}/${m.name}`,
      issue: m.issue ?? unusable(m, role, supervised),
    }))
    if (!matches.length) {
      issues.push({ index, file, reason: "未找到文件", options })
      continue
    }
    // 同名文件视为同一块电芯。已建立索引的副本优先；内容不同时平台按文件名读取修改时间最新的一份，这里取同一份
    const indexed = matches.filter((m) => !m.issue)
    const ranked = [...(indexed.length ? indexed : matches)].sort(
      (a, b) => b.modifiedAt - a.modifiedAt || (a.group < b.group ? -1 : a.group > b.group ? 1 : 0),
    )
    const pick = selected
      ? (ranked.find((m) => m.id === selected) ?? matches.find((m) => m.id === selected))
      : ranked[0]
    if (!pick?.digest) {
      issues.push({
        index,
        file,
        reason: selected ? "指定来源已变化" : (pick?.issue ?? "没有可用的索引记录"),
        options,
      })
      continue
    }
    if (used.has(pick.id)) {
      issues.push({ index, file, reason: "重复分配同一文件", options })
      continue
    }
    used.add(pick.id)
    const member: DatasetMember = {
      ...pick,
      state: "current",
      digest: pick.digest,
      unreadableSignal: !!pick.unreadableSignal,
    }
    const why = unusable(pick, role, supervised)
    if (why) {
      // 平台训练时同样不使用这些电芯：作为排除的成员留在数据集里
      skipped.set(why, [...(skipped.get(why) ?? []), file])
      chosen.push({ member, role: "excluded" })
      continue
    }
    if (indexed.length > 1 && new Set(indexed.map((m) => m.digest)).size > 1)
      replaced.push(`${file}（取 ${pick.group}）`)
    chosen.push({ member, role })
  }
  const counts: RoleCounts = { train: 0, validation: 0, test: 0, excluded: 0 }
  for (const { role } of chosen) counts[role]++
  const warnings = [...skipped].map(([why, names]) =>
    names.length > 5
      ? `${listed(names, `共 ${names.length} 块电芯${why}`)}，已排除；平台训练时同样不使用它们。`
      : `电芯 ${listed(names, "")} ${why}，已排除；平台训练时同样不使用它们。`,
  )
  if (replaced.length)
    warnings.push(
      replaced.length > 5
        ? `${listed(replaced, `共 ${replaced.length} 个文件名在多个分组中内容不同`)}，已各取修改时间最新的一份，与平台按文件名读取时一致。`
        : `文件名 ${listed(replaced, "")} 在多个分组中内容不同，已各取修改时间最新的一份，与平台按文件名读取时一致。`,
    )
  const preview: ImportPreview = {
    counts,
    issues,
    signature: fingerprint([inference, chosen]),
    blockers: [],
    warnings,
  }
  if (!issues.length) {
    const result = partition(
      "import",
      chosen.map((x) => x.member),
      assignedParameters(chosen, inference),
    )
    preview.blockers = result.blockers
    preview.warnings.push(...result.warnings)
  }
  return { chosen, preview }
}

export function previewImport(db: Database, input: ImportRequest) {
  return plan(db, input).preview
}

export function createImport(db: Database, input: CreateImport) {
  return db.transaction(() => {
    const { chosen, preview } = plan(db, input)
    if (preview.issues.length || preview.signature !== input.signature)
      throw new UserError("文件记录或标签已变化，请重新核对来源。", 409)
    if (preview.blockers[0]) throw new UserError(preview.blockers[0], 409)
    return createAssignedDataset(db, input.name, chosen, undefined, input.inference)
  })()
}
