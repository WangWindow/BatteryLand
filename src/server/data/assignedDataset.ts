import type { Database } from "bun:sqlite"
import { type DatasetMember, defaultParameters, type Role, type SplitParameters } from "../../contracts/http/datasets"
import type { CreatedMerge, MergeInput } from "../../contracts/http/merge"
import { UserError } from "../errors"
import { fingerprint } from "./catalog"
import { datasetId, freezeMembers, nextDatasetVersion, readMembers } from "./datasets"
import { partition } from "./partitions"
import { saveSplit } from "./splits"

export interface AssignedMember {
  member: DatasetMember
  role: Role
}

export function assignedParameters(chosen: AssignedMember[], inference = false): SplitParameters {
  const unlabelled = chosen.some(({ member, role }) => role !== "excluded" && member.cycles === null)
  return {
    ...defaultParameters,
    mode: inference || unlabelled ? "inference" : "manual",
    pins: chosen.map(({ member, role }) => ({ id: member.id, role })),
  }
}

/** Caller resolves the selection and checks the preview in the same write transaction. */
export function createAssignedDataset(
  db: Database,
  title: string,
  chosen: AssignedMember[],
  inputs?: MergeInput[],
  inference = false,
): CreatedMerge {
  const first = chosen[0]?.member
  if (!first) throw new UserError("至少需要一块电池。")
  const parent = datasetId(db, { name: title })
  const version = crypto.randomUUID()
  const origins = new Set(chosen.map(({ member: m }) => m.sourceId))
  const name = origins.size === 1 ? first.sourceName : `${origins.size} 个数据源`
  const scanned = db
    .query<{ at: number }, [string]>(
      "SELECT max(scanned_at) AS at FROM sources WHERE id IN(SELECT value FROM json_each(?))",
    )
    .get(JSON.stringify([...origins]))
  const frozen = fingerprint(
    chosen.map(({ member: m }) => [m.sourceId, m.group, m.name, m.digest, m.rawLabel, m.labelFile, m.labelKey]),
  )
  db.run(
    `INSERT INTO dataset_versions(id,dataset_id,version,source_id,source_name,scanned_at,created_at,signature,merged_from)
          VALUES(?,?,?,?,?,?,?,?,?)`,
    [
      version,
      parent,
      nextDatasetVersion(db, parent),
      first.sourceId,
      name,
      scanned?.at ?? Date.now(),
      Date.now(),
      frozen,
      inputs ? JSON.stringify(inputs) : null,
    ],
  )
  freezeMembers(
    db,
    version,
    chosen.map(({ member }) => member.id),
  )
  const parameters = assignedParameters(chosen, inference)
  const { signature } = partition(version, readMembers(db, version), parameters)
  const split = saveSplit(db, version, { name: title, parameters, signature })
  return { version, split: split.id }
}
