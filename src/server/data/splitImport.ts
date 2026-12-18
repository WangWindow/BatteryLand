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
  issue: string | null
}

function candidates(db: Database, names: Set<string>) {
  // A manifest can only select files in the catalog. Never resolve paths supplied by a client.
  const rows = db
    .query<Candidate, [string]>(`WITH m AS (
   SELECT f.*,f.id AS file_id,r.digest,r.error FROM files f LEFT JOIN file_reviews r ON r.file_id=f.id
   WHERE f.name IN (SELECT value FROM json_each(?))
  ) SELECT ${profileFields},s.name AS sourceName,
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

function plan(db: Database, input: ImportRequest) {
  const { entries, inference } = input
  const files = candidates(db, new Set(entries.map((e) => e.file)))
  const counts: RoleCounts = { train: 0, validation: 0, test: 0, excluded: 0 }
  const issues: ImportIssue[] = []
  const chosen: AssignedMember[] = []
  const used = new Set<string>()
  const supervised = entries.some((e) => e.role === "train" || e.role === "validation")
  let choices = 0
  for (const [index, { file, role, selected, snapshot }] of entries.entries()) {
    counts[role]++
    const matches = (files.get(file) ?? []).filter((m) => !snapshot || snapshot.group === m.group)
    choices += matches.length
    if (choices > 200000) throw new UserError("同名候选过多，请拆分清单后再试。", 413)
    const options = matches.map((m) => {
      let issue = m.issue ?? undefined
      if (!issue && snapshot) {
        const l = snapshot.labels
        if (snapshot.digest !== m.digest || l.cellId !== m.cellId) issue = "内容或电池编号不符"
        else if (
          l.cycles !== m.cycles ||
          l.rawLabel !== m.rawLabel ||
          l.labelFile !== m.labelFile ||
          l.labelKey !== m.labelKey
        )
          issue = "寿命标签不符"
      }
      if (!issue && role !== "excluded") {
        if (m.unreadableSignal) issue = "信号不可用"
        else if (supervised && m.cycles === null) issue = "缺少有效寿命标签"
      }
      return { id: m.id, sourceId: m.sourceId, source: m.sourceName, path: `${m.group}/${m.name}`, issue }
    })
    const available = options.filter((o) => !o.issue)
    const pick = selected
      ? options.find((o) => o.id === selected)
      : options.length === 1
        ? options[0]
        : snapshot && available.length === 1
          ? available[0]
          : undefined
    const match = pick && matches.find((m) => m.id === pick.id)
    const reason = !matches.length
      ? "未找到文件"
      : !pick
        ? selected
          ? "指定来源已变化"
          : available.length
            ? "请选择同名文件来源"
            : "没有可用的索引记录"
        : (pick.issue ?? (used.has(pick.id) ? "重复分配同一文件" : ""))
    if (reason || !match?.digest) {
      issues.push({ index, file: snapshot ? `${snapshot.group}/${file}` : file, reason, options })
      continue
    }
    used.add(match.id)
    chosen.push({
      member: { ...match, state: "current", digest: match.digest, unreadableSignal: !!match.unreadableSignal },
      role,
    })
  }
  const preview: ImportPreview = {
    counts,
    issues,
    signature: fingerprint([inference, chosen]),
    blockers: [],
    warnings: [],
  }
  if (!issues.length) {
    const result = partition(
      "import",
      chosen.map((x) => x.member),
      assignedParameters(chosen, inference),
    )
    preview.blockers = result.blockers
    preview.warnings = result.warnings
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
