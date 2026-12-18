import type { Database } from "bun:sqlite"
import type { Study, StudyDetail, StudyIssue, StudyReport, StudySpec, StudyState } from "../../contracts/http/studies"
import { UserError } from "../errors"
import type { Inputs } from "./inputs"

const columns = `id,name,spec,state,message,network,created_at AS createdAt,finished_at AS finishedAt,total,completed,reused,failed`
interface Row extends Omit<Study, "spec"> {
  spec: string
}
export function listStudies(db: Database): Study[] {
  return db
    .query<Row, []>(`SELECT ${columns} FROM study_jobs ORDER BY created_at DESC`)
    .all()
    .map((row) => ({ ...row, spec: JSON.parse(row.spec) }))
}

export function study(db: Database, id: string): StudyDetail {
  const row = db
    .query<Row & { issues: string; groups: string; result: string | null }, [string]>(`SELECT ${columns},issues,result,
    json_extract(inputs,'$.groups') AS groups FROM study_jobs WHERE id=?`)
    .get(id)
  if (!row) throw new UserError("未找到域分析记录。", 404)
  const { result, groups, issues, ...info } = row
  return {
    ...info,
    spec: JSON.parse(info.spec),
    issues: JSON.parse(issues),
    groups: JSON.parse(groups),
    report: result ? JSON.parse(result) : null,
  }
}

export function loadStudy(db: Database, id: string) {
  const row = db
    .query<{ inputs: string; spec: string }, [string]>("SELECT inputs,spec FROM study_jobs WHERE id=?")
    .get(id)
  if (!row) throw new UserError("已移除域分析记录。", 404)
  return { inputs: JSON.parse(row.inputs) as Inputs, spec: JSON.parse(row.spec) as StudySpec }
}

export function finish(
  db: Database,
  id: string,
  state: Exclude<StudyState, "preparing" | "queued">,
  message: string,
  issues: StudyIssue[] = [],
  report?: StudyReport,
) {
  db.run(`UPDATE study_jobs SET state=?,message=?,finished_at=?,issues=?,result=? WHERE id=? AND finished_at IS NULL`, [
    state,
    message.slice(0, 500),
    Date.now(),
    JSON.stringify(issues),
    report ? JSON.stringify(report) : null,
    id,
  ])
}
