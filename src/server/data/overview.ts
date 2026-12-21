import type { Database } from "bun:sqlite"
import type { Catalog, ConditionFlow, ProfileFlow, ProtocolFlow, SourceMatch } from "../../contracts/http/catalog"
import type { FileQuery, Group } from "../../contracts/http/data"
import { UserError } from "../errors"
import { fileScope, lifeBand, peakBand } from "./files"

/** Public summaries and drill-downs use the same predicates. Only file paths affect flow widths. */
export function matchedSources(db: Database, query: FileQuery) {
  const { from, values } = fileScope(db, undefined, query)
  return db
    .query<SourceMatch, (string | number)[]>(`SELECT f.source_id AS id,count(*) AS files,
    count(f.cycles) AS matched,count(r.digest) AS reviewed,sum(f.bytes) AS bytes ${from}
    GROUP BY f.source_id ORDER BY files DESC,id`)
    .all(...values)
}

type Summary = Omit<
  Catalog,
  | "groups"
  | "lifetimes"
  | "issuesByRule"
  | "materials"
  | "cathodes"
  | "forms"
  | "flows"
  | "protocols"
  | "conditions"
  | "sharedNames"
>

export function readCatalog(db: Database, source: string | undefined, query: FileQuery): Catalog {
  const { from, values } = fileScope(db, source, query)
  const groups = db
    .query<Group, (string | number)[]>(`SELECT f.group_name AS name,count(*) AS files,
    count(f.cycles) AS matched,count(f.label_key)-count(f.cycles) AS invalid,
    sum(f.copies>1) AS duplicates,sum(f.selected) AS selected,sum(f.bytes) AS bytes
    ${from} GROUP BY f.group_name ORDER BY f.group_name COLLATE NOCASE`)
    .all(...values)
  const sharedNames = source
    ? 0
    : (db
        .query<{ n: number }, (string | number)[]>(`SELECT count(*) AS n ${from}
    AND EXISTS(SELECT 1 FROM files other WHERE other.name_key=f.name_key AND other.source_id<>f.source_id)`)
        .get(...values)?.n ?? 0)
  const summary = db
    .query<Summary, (string | number)[]>(`WITH reports AS (
      SELECT r.digest, count(DISTINCT f.cycles) AS labels,count(*) paths, count(r.error) failures, count(*)-count(r.file_id) unchecked,
      p.cell_key, p.issue_count, p.quality, max(f.cycles) AS maxLabel ${from} GROUP BY r.digest
    )
    SELECT coalesce(sum(paths) FILTER (WHERE reports.digest IS NOT NULL),0) reviewed,count(reports.digest) contents,
      coalesce(sum(paths) FILTER(WHERE reports.digest IS NOT NULL AND (o.digest IS NULL OR json_type(quality,'$.stats') IS NULL)),0) AS outdated,
      count(*) FILTER(WHERE reports.digest IS NOT NULL AND labels>0) AS labelledCells,
      count(*) FILTER(WHERE maxLabel>o.max_cycle) AS beyond,
      count(DISTINCT cell_key) AS knownCells,count(*) FILTER(WHERE reports.digest IS NOT NULL AND cell_key IS NULL) AS missingIds,
      coalesce(sum(failures),0) failed,coalesce(sum(unchecked),0) pending,
      coalesce(sum(paths) FILTER (WHERE issue_count>0),0) issues,
      coalesce(sum(paths) FILTER (WHERE reports.digest IS NOT NULL AND labels>1),0) conflicts,
      coalesce(sum(paths-1) FILTER (WHERE reports.digest IS NOT NULL),0) copies,
      coalesce(sum(json_extract(quality,'$.cycles')),0) cycles,
      coalesce(sum(json_extract(quality,'$.points')),0) points FROM reports LEFT JOIN cell_observations o ON o.digest=reports.digest`)
    .get(...values)
  if (!summary) throw new UserError("无法读取分析概览。", 503)
  const reviewed = `${from} AND p.digest IS NOT NULL`
  const lifetimes = db
    .query<Catalog["lifetimes"][number], (string | number)[]>(`SELECT ${lifeBand} AS band,count(*) AS files,
      min(f.cycles) AS min,max(f.cycles) AS max,avg(f.cycles) AS mean
      ${from} AND f.cycles IS NOT NULL GROUP BY band`)
    .all(...values)
  const issuesByRule = db
    .query<Catalog["issuesByRule"][number], (string | number)[]>(`WITH problems AS (
      SELECT f.id, p.quality ${reviewed} AND p.issue_count>0
    ) SELECT json_extract(issue.value,'$.rule') AS rule,count(DISTINCT problems.id) AS files
      FROM problems, json_each(problems.quality,'$.issues') issue GROUP BY rule ORDER BY files DESC,rule`)
    .all(...values)
  const flows = db
    .query<ProfileFlow, (string | number)[]>(`SELECT p.material,p.capacity_band AS capacity,
    CASE WHEN p.issue_count>0 THEN 'issues' ELSE 'clear' END AS review,count(*) files
    ${reviewed} GROUP BY material,capacity,review ORDER BY files DESC,material,capacity,review`)
    .all(...values)
  const protocols = db
    .query<ProtocolFlow, (string | number)[]>(`SELECT p.material,
    json_extract(p.metadata,'$.chargeRates') chargeProtocol,
    json_extract(p.metadata,'$.dischargeRates') dischargeProtocol,count(*) files
    ${reviewed} GROUP BY material,chargeProtocol,dischargeProtocol ORDER BY files DESC,material,chargeProtocol,dischargeProtocol`)
    .all(...values)
  const conditions = db
    .query<ConditionFlow, (string | number)[]>(`SELECT p.form,p.material,${peakBand} AS peak,count(*) files
    ${reviewed} GROUP BY form,material,peak ORDER BY files DESC,form,material,peak`)
    .all(...values)
  const cathodes = db
    .query<Catalog["cathodes"][number], (string | number)[]>(`SELECT p.material,
    json_extract(p.metadata,'$.cathode') AS value,count(*) AS files ${reviewed}
    AND json_extract(p.metadata,'$.cathode') IS NOT NULL
    GROUP BY p.material,value ORDER BY p.material,value`)
    .all(...values)
  return {
    ...summary,
    sharedNames,
    groups,
    lifetimes,
    issuesByRule,
    flows,
    protocols,
    conditions,
    cathodes,
    forms: [...new Set(conditions.map((row) => row.form))].sort(),
    materials: [...new Set(flows.map((row) => row.material))].sort(),
  }
}
