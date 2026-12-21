import {
  type Assignment,
  type DatasetMember,
  type IncludedRole,
  includedRoles,
  type Role,
  type RoleCounts,
  type SplitParameters,
  type SplitPreview,
  type SplitReason,
  splitAlgorithm,
} from "../../contracts/http/datasets"
import { UserError } from "../errors"
import { fingerprint } from "./catalog"
import { identityKeys } from "./identity"

/** Connected components matter when A shares B's bytes and B shares C's recorded identifier. */
export function identities(members: DatasetMember[]) {
  const parent = new Map<string, string>()
  const seen = new Map<string, string>()
  function root(id: string): string {
    let target = id
    while (parent.has(target)) target = parent.get(target) ?? target
    if (target !== id) parent.set(id, target)
    return target
  }
  for (const member of members) {
    for (const key of identityKeys(member)) {
      const previous = seen.get(key)
      if (previous) {
        const a = root(member.id),
          b = root(previous)
        if (a !== b) parent.set(a, b)
      } else seen.set(key, member.id)
    }
  }
  const groups = new Map<string, DatasetMember[]>()
  for (const member of members) {
    const key = root(member.id)
    const group = groups.get(key)
    if (group) group.push(member)
    else groups.set(key, [member])
  }
  return groups.values()
}

function ineligible(file: DatasetMember, mode: SplitParameters["mode"]): SplitReason | undefined {
  if (mode !== "inference" && file.cycles === null) return file.labelKey === null ? "missingLabel" : "invalidLabel"
  if (file.unreadableSignal) return "missingSignal"
}

function parametersFor(input: SplitParameters, members: DatasetMember[]): SplitParameters {
  const { train, validation, test } = input.ratios
  if (input.mode === "random" && train + validation + test !== 100)
    throw new UserError("三项比例之和需为 100%，不使用的组填 0。")
  const pins = new Map<string, Role>()
  for (const { id, role } of input.pins) {
    if (pins.has(id)) throw new UserError("同一文件只能指定一次。")
    pins.set(id, role)
  }
  // Canonical order makes a saved rule independent of click order and table sorting.
  const ordered: SplitParameters["pins"] = []
  for (const file of members) {
    const role = pins.get(file.id)
    if (!role) continue
    if (input.mode === "inference" && role !== "test" && role !== "excluded")
      throw new UserError("仅推理的划分只能指定为测试或排除。")
    if (role !== "excluded" && ineligible(file, input.mode))
      throw new UserError("选中的文件缺少可用信号或所需的寿命标签。")
    ordered.push({ id: file.id, role })
  }
  if (ordered.length !== pins.size) throw new UserError("指定项中含有其他数据集版本的文件。", 409)
  return {
    mode: input.mode,
    target_task_type: input.target_task_type,
    seed: input.mode === "random" ? input.seed : 0,
    ratios: input.mode === "random" ? { train, validation, test } : { train: 0, validation: 0, test: 0 },
    pins: ordered,
  }
}

function allocate(counts: RoleCounts, remaining: number, ratios: SplitParameters["ratios"]) {
  const total = remaining + counts.train + counts.validation + counts.test
  const goal = { ...counts }
  const active = includedRoles.filter((role) => ratios[role] > 0)
  for (const role of active) {
    if (!goal[role] && remaining > 0) {
      goal[role]++
      remaining--
    }
  }
  // Allocate by largest outstanding deficit, respecting the fixed members and zero ratios.
  const deficit = (role: IncludedRole) => ratios[role] * total - 100 * goal[role]
  while (remaining-- > 0) {
    const next = active.reduce((a, b) => (deficit(b) > deficit(a) ? b : a))
    goal[next]++
  }
  return goal
}

export function roleCounts(assignments: Assignment[]): RoleCounts {
  const totals = { train: 0, validation: 0, test: 0, excluded: 0 }
  for (const row of assignments) totals[row.role]++
  return totals
}

export function partition(versionId: string, members: DatasetMember[], input: SplitParameters): SplitPreview {
  const parameters = parametersFor(input, members)
  const pins = new Map(parameters.pins.map((pin) => [pin.id, pin.role]))
  const rows = new Map<string, Assignment>()
  const pending: { assignment: Assignment; rank: string }[] = []
  const blockers: string[] = []
  const warnings: string[] = []
  let missingCells = 0
  let conflicts = 0,
    unspecified = 0,
    repeated = 0
  for (const family of identities(members)) {
    const digests = [...new Set(family.map((file) => file.digest))].sort()
    const groupKey = fingerprint(digests)
    if (family.length > 1) repeated++
    const candidates: DatasetMember[] = []
    for (const file of family) {
      const why = ineligible(file, parameters.mode)
      if (why || pins.get(file.id) === "excluded")
        rows.set(file.id, { id: file.id, groupKey, role: "excluded", reason: why ?? "pinned" })
      else candidates.push(file)
    }
    if (!candidates.length) continue
    const fixed = candidates.filter((file) => pins.has(file.id))
    const first = candidates[0]
    const different = candidates.some((file) => file.cycles !== first?.cycles || file.digest !== first?.digest)
    const ambiguous = fixed.length > 1 || (!fixed.length && different)
    const picked = ambiguous ? undefined : (fixed[0] ?? first)
    if (ambiguous) conflicts++
    for (const file of candidates) {
      const id = file.id
      if (!picked) {
        rows.set(id, { id, role: "excluded", reason: "conflict", groupKey })
      } else if (id !== picked.id) {
        rows.set(id, {
          id,
          role: "excluded",
          reason: file.digest === picked.digest ? "duplicate" : "identity",
          groupKey,
        })
      } else {
        const fixedRole = pins.get(id)
        const assignment: Assignment = {
          id,
          role: fixedRole ?? "excluded",
          reason: fixedRole ? "pinned" : "unassigned",
          groupKey,
        }
        rows.set(id, assignment)
        if (!fixedRole) {
          if (parameters.mode === "inference") {
            assignment.role = "test"
            assignment.reason = "inference"
          } else if (parameters.mode === "manual") unspecified++
          else pending.push({ assignment, rank: fingerprint([splitAlgorithm, parameters.seed, groupKey]) })
        }
      }
    }
  }
  if (conflicts) blockers.push(`${conflicts} 组关联文件存在冲突。每组请选择一份并指定用途，或全部排除。`)
  if (unspecified) blockers.push(`仍有 ${unspecified} 组未指定用途。请手工分配或明确排除。`)
  if (repeated > conflicts) warnings.push(`有 ${repeated - conflicts} 组文件内容、编号或名称重复，每组最多纳入一份。`)

  if (parameters.mode === "random") {
    const counts = roleCounts([...rows.values()].filter((row) => row.role !== "excluded"))
    const goal = allocate(counts, pending.length, parameters.ratios)
    pending.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0))
    let index = 0
    for (const role of includedRoles) {
      for (let i = counts[role]; i < goal[role]; i++) {
        const entry = pending[index++]
        if (!entry) throw new Error("Incomplete partition")
        entry.assignment.role = role
        entry.assignment.reason = "random"
      }
    }
    const active = includedRoles.filter((role) => parameters.ratios[role] > 0)
    const available = goal.train + goal.validation + goal.test
    missingCells = Math.max(0, active.length - available)
    if (missingCells)
      blockers.push(
        `当前比例需要至少 ${active.length} 块独立电芯。可用 ${available} 块，还缺 ${missingCells} 块，请检查被排除的成员或补充数据。`,
      )
    else if (active.some((role) => !goal[role]))
      blockers.push("手动指定的成员集中在其他组。请释放部分指定项，为每个非零比例的分组至少留一块电芯。")
    if (includedRoles.some((role) => !parameters.ratios[role] && counts[role]))
      warnings.push("某组比例为零，仍保留了手动指定的成员。")
  }

  const assignments = members.map((file) => {
    const row = rows.get(file.id)
    if (!row) throw new Error("Missing partition entry")
    return row
  })
  const counts = roleCounts(assignments)
  if (parameters.mode === "inference") {
    if (!counts.test) blockers.push("仅推理的划分至少需要一块有信号的电芯。")
    const unknown = members.filter((file) => file.cycles === null && rows.get(file.id)?.role === "test").length
    if (unknown) warnings.push(`${unknown} 块电芯没有有效 EOL，将保留预测，计算误差时跳过。`)
  } else if (!counts.train && !counts.validation && !counts.test && !missingCells)
    blockers.push("请至少纳入一块有有效寿命标签和信号的电芯。")
  const issues = members.filter((file) => file.problems && rows.get(file.id)?.role !== "excluded").length
  if (issues) warnings.push(`已纳入的文件中有 ${issues} 份信号待复核，请确认是否保留。`)
  return {
    parameters,
    assignments,
    counts,
    missingCells: missingCells || undefined,
    blockers,
    warnings,
    signature: fingerprint([splitAlgorithm, versionId, parameters, assignments]),
  }
}
