import { Database } from "bun:sqlite"
import { join } from "node:path"
import { isSeq, parseDocument } from "yaml"
import { parseConfig } from "../../contracts/compute/config"
import { normalizedId } from "../data/identity"
import { indexInputs } from "../experiments/inputs"
import initialSchema from "./migrations/001_library.sql" with { type: "text" }
import catalogSchema from "./migrations/002_catalog.sql" with { type: "text" }
import selectionViewSchema from "./migrations/003_selection_view.sql" with { type: "text" }
import uploadSchema from "./migrations/004_uploads.sql" with { type: "text" }
import experimentSchema from "./migrations/005_experiments.sql" with { type: "text" }
import modelsSchema from "./migrations/006_models.sql" with { type: "text" }
import transferSchema from "./migrations/007_transfer.sql" with { type: "text" }
import domainSchema from "./migrations/008_domains.sql" with { type: "text" }
import federationSchema from "./migrations/009_federation.sql" with { type: "text" }
import precisionSchema from "./migrations/010_export_precision.sql" with { type: "text" }
import activitySchema from "./migrations/011_activity.sql" with { type: "text" }
import identitySchema from "./migrations/012_identity.sql" with { type: "text" }
import revisionSchema from "./migrations/013_revisions.sql" with { type: "text" }
import parallelSchema from "./migrations/014_parallelism.sql" with { type: "text" }
import runLookupSchema from "./migrations/015_run_lookup.sql" with { type: "text" }

import managementSchema from "./migrations/016_data_management.sql" with { type: "text" }

import evaluationSchema from "./migrations/017_optional_evaluation.sql" with { type: "text" }
import resourcesSchema from "./migrations/018_resources.sql" with { type: "text" }
import observationsSchema from "./migrations/019_observations.sql" with { type: "text" }
import cudaTasksSchema from "./migrations/020_cuda_tasks.sql" with { type: "text" }
import mergedSchema from "./migrations/021_merged_datasets.sql" with { type: "text" }
import datasetVersionsSchema from "./migrations/022_dataset_versions.sql" with { type: "text" }
import datasetNotesSchema from "./migrations/023_dataset_notes.sql" with { type: "text" }
import weightSchema from "./migrations/024_weights.sql" with { type: "text" }
import componentSchema from "./migrations/025_components.sql" with { type: "text" }
import taskHistorySchema from "./migrations/026_task_history.sql" with { type: "text" }
import studySchema from "./migrations/027_studies.sql" with { type: "text" }
import federationRoundSchema from "./migrations/028_federation_rounds.sql" with { type: "text" }

function indexCurrentExperiments(db: Database) {
  const rows = db.query<{ id: string; yaml: string }, []>("SELECT id,yaml FROM experiments")
  for (const { id, yaml } of rows.iterate()) {
    const { config } = parseConfig(yaml)
    if (!config) throw new Error(`无法读取实验 ${id} 的已有配置，未更新数据库。`)
    indexInputs(db, id, config)
  }
}

function backfillClients(db: Database) {
  const rows = db.query<{ experiment_id: string; yaml: string }, []>(
    "SELECT experiment_id,yaml FROM experiment_revisions",
  )
  const add = db.query("INSERT OR IGNORE INTO client_dependencies(split_id,experiment_id) VALUES(?,?)")
  for (const { experiment_id, yaml } of rows.iterate()) {
    const doc = parseDocument(yaml)
    const extra = doc.get("additional_splits", true)
    const clients = isSeq(extra) ? extra.toJSON() : []
    for (const split of clients) {
      if (typeof split !== "string") throw new Error("已有联邦实验的客户端划分标识无效。")
      add.run(split, experiment_id)
    }
  }
}

/** Backfill in bounded pages so a large existing dataset does not have to fit in memory twice. */
function populateNames(db: Database) {
  for (const table of ["files", "dataset_members"]) {
    const rows = db.query<{ rowid: number; name: string }, [number]>(
      `SELECT rowid,name FROM ${table} WHERE rowid>? ORDER BY rowid LIMIT 2000`,
    )
    const update = db.query(`UPDATE ${table} SET name_key=? WHERE rowid=?`)
    let last = 0
    for (;;) {
      const page = rows.all(last)
      if (!page.length) break
      for (const { rowid, name } of page) {
        update.run(normalizedId(name), rowid)
        last = rowid
      }
    }
  }
}

const migrations = [
  initialSchema,
  catalogSchema,
  selectionViewSchema,
  uploadSchema,
  experimentSchema,
  modelsSchema,
  transferSchema,
  domainSchema,
  federationSchema,
  precisionSchema,
  activitySchema,
  identitySchema,
  revisionSchema,
  parallelSchema,
  runLookupSchema,
  managementSchema,
  evaluationSchema,
  resourcesSchema,
  observationsSchema,
  cudaTasksSchema,
  mergedSchema,
  datasetVersionsSchema,
  datasetNotesSchema,
  weightSchema,
  componentSchema,
  taskHistorySchema,
  studySchema,
  federationRoundSchema,
]

/** Keep the exclusive reservation separate from the WAL used by actual queries. */
export function openStorage(stateDir: string) {
  const lock = new Database(join(stateDir, "instance.lock"))
  try {
    lock.run("PRAGMA busy_timeout = 0")
    lock.run("BEGIN EXCLUSIVE")
  } catch (cause) {
    lock.close()
    throw new Error("无法锁定数据目录。请检查目录权限，或使用已启动的 BatteryLand 实例。", { cause })
  }

  let opened: Database | undefined
  function close() {
    try {
      opened?.close()
    } finally {
      lock.close()
    }
  }
  try {
    const db = new Database(join(stateDir, "batteryland.sqlite"), { create: true, strict: true })
    opened = db
    db.run("PRAGMA foreign_keys = ON")
    db.run("PRAGMA journal_mode = WAL")
    const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version
    if (version === undefined || version < 0 || version > migrations.length) {
      throw new Error("当前数据库由较新版本创建，请使用对应版本的 BatteryLand。")
    }
    if (version < migrations.length) {
      db.transaction(() => {
        for (const [index, sql] of migrations.entries()) {
          if (index < version) continue
          db.run(sql)
          if (sql === identitySchema) populateNames(db)
          if (sql === managementSchema) backfillClients(db)
          if (sql === initialSchema) db.run("INSERT INTO instance(id) VALUES (?)", [crypto.randomUUID()])
        }
        if (version <= migrations.indexOf(resourcesSchema)) indexCurrentExperiments(db)
        db.run(`PRAGMA user_version = ${migrations.length}`)
      })()
    }
    const instance = db.query<{ id: string }, []>("SELECT id FROM instance").get()?.id
    if (!instance) throw new Error("数据目录缺少实例标识，请核对数据盘及备份。")
    return {
      db,
      instance,
      close,
    }
  } catch (error) {
    close()
    throw error
  }
}
