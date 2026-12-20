import type { Database } from "bun:sqlite"
import type { EvaluationRole } from "../../contracts/http/experiments"
import type { Participant } from "../../contracts/http/federation"
import type { ModelAsset } from "../../contracts/http/models"

import { trainingSubset, usable } from "./members"

// When an exported graph is re-imported, retain any known training provenance.
export function modelSources(db: Database, asset: ModelAsset) {
  if (!asset.manifest) return []
  return db
    .query<
      { id: string },
      [string]
    >(`WITH related AS (SELECT r.id, r.config, r.trial FROM model_assets a JOIN runs r ON r.id=a.source_id
      WHERE a.state='ready' AND json_extract(a.manifest,'$.modelSha256')=?)
    SELECT id FROM related UNION SELECT json_extract(config,'$.source_run_id') FROM related
      WHERE trial IS NOT NULL AND json_extract(trial,'$.method')<>'scratch'`)
    .all(asset.manifest.modelSha256)
    .flatMap((row) => weightSources(db, row.id))
}

/** Include the base run for fine-tuned weights, including partial target training. */
export function weightSources(db: Database, id: string) {
  const rows = db
    .query<{ id: string }, [string]>(`WITH RECURSIVE ancestors(id) AS (
    SELECT ?1
    UNION SELECT json_extract(r.config,'$.source_run_id') FROM ancestors a JOIN runs r ON r.id=a.id
        WHERE r.trial IS NOT NULL AND json_extract(r.trial,'$.method')<>'scratch'
   ) SELECT r.id FROM ancestors a JOIN runs r ON r.id=a.id`)
    .all(id)
  return rows.map((r) => r.id)
}

type Scope = "inference" | "transfer" | "clients"

interface Reference {
  split: string
  clients: string | null
  seed: number
  cutoff: number
  size: number | null
}

/** Reconstruct transfer subsets from the frozen partition, without consulting the live source. */
function references(db: Database, sources: string[], scope: Scope) {
  const complete = new Set<string>()
  const sampled: { split: string; files: string[] }[] = []
  if (scope === "clients") return { complete: sources, sampled }
  const rows = db
    .query<Reference, [string]>(`SELECT split_id AS split,clients,json_extract(config,'$.early_cycles') AS cutoff,
    coalesce(json_extract(trial,'$.seed'),json_extract(config,'$.seed')) AS seed, json_extract(trial,'$.trainCount') AS size
    FROM runs WHERE id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(sources))
  const training = db.query<
    { id: string; digest: string; eol: number | null },
    [string]
  >(`SELECT a.file_id AS id, m.digest, m.cycles AS eol FROM split_members a
    JOIN dataset_members m ON m.version_id=a.version_id AND m.file_id=a.file_id
    WHERE a.split_id=? AND a.role='train'`)
  for (const { split, clients, seed, size, cutoff } of rows) {
    if (size === null || scope === "transfer") {
      complete.add(split)
      if (clients) for (const client of JSON.parse(clients) as Participant[]) complete.add(client.splitId)
    } else {
      const chosen = trainingSubset(
        training.all(split).filter((row) => usable(row, cutoff)),
        seed,
        size,
      )
      sampled.push({ split, files: [...chosen] })
    }
  }
  return { complete: [...complete], sampled }
}

/** Match by content or a normalized identity, including aliases from each participating cell's family. */
export function overlaps(
  db: Database,
  sources: string[],
  target?: string | string[],
  scope: Scope = "inference",
  role: EvaluationRole = "test",
) {
  if (!sources.length) return new Map<string, number>()
  const { complete, sampled } = references(db, sources, scope)
  const wholeDomain = scope !== "inference"
  const values: string[] = []
  const withSamples = sampled.length > 0
  // Expand each frozen sample once. A correlated json_each would rescan its entire file list per cell.
  const sampleTable = withSamples
    ? `sampled AS MATERIALIZED (
    SELECT json_extract(value,'$.split') AS split_id, json_extract(value,'$.files') AS files
    FROM json_each(?)
  ),`
    : ""
  const samples = withSamples
    ? `UNION ALL SELECT a.* FROM participating_cells a
    WHERE a.split_id IN (SELECT split_id FROM sampled) AND
    (a.role='validation' OR (a.role='train' AND (a.split_id,a.file_id) IN
      (SELECT p.split_id,f.value FROM sampled p, json_each(p.files) f)))`
    : ""
  if (withSamples) values.push(JSON.stringify(sampled))
  values.push(JSON.stringify(complete))
  const targets = target ? "AND split_id IN (SELECT value FROM json_each(?))" : ""
  if (target) values.push(JSON.stringify(Array.isArray(target) ? target : [target]))
  const matches = ["digest", "cell_key", "name_key"]
    .map(
      (key) => `SELECT t.split_id,t.file_id
    FROM targets t JOIN seen s ON t.${key}=s.${key}
    ${scope === "clients" ? "WHERE t.split_id<>s.split_id" : ""}`,
    )
    .join(" UNION ")
  const rows = db
    .query<{ id: string; total: number }, string[]>(`WITH ${sampleTable} seen AS MATERIALIZED (
    SELECT * FROM participating_cells WHERE split_id IN (SELECT value FROM json_each(?))
    ${wholeDomain ? "" : "AND role IN ('train','validation')"} ${samples}
  ), targets AS MATERIALIZED (
    SELECT * FROM participating_cells WHERE ${wholeDomain ? "1" : role === "validation" ? "role='validation'" : "role='test'"} ${targets}
  )
  SELECT split_id AS id,count(*) AS total FROM (${matches}) GROUP BY split_id`)
    .all(...values)
  return new Map(rows.map((r) => [r.id, r.total]))
}
