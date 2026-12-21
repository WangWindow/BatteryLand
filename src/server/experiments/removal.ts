import type { Database } from "bun:sqlite"
import type { Removal } from "../../contracts/http/removal"
import { fingerprint } from "../data/catalog"
import { releaseSnapshots } from "../data/removal"
import { UserError } from "../errors"
import { getModel } from "../models/catalog"
import { type Dependency, removalUsage } from "../storage/removal"
import { getExperiment } from "./drafts"

function confirm(preview: Removal, key: string) {
  if (preview.key !== key) throw new UserError("内容或引用已经变化，请刷新后重新确认。", 409)
  const use = preview.blocked[0]
  if (use) throw new UserError(`「${use.name}」仍在使用此项，请先处理关联内容。`, 409)
}

const experimentRef = `SELECT 'experiment' AS kind,e.id,e.name,
  coalesce((SELECT min(created_at) FROM runs WHERE experiment_id=e.id),e.updated_at) AS at,e.archived FROM experiments e`
const drafts = `${experimentRef} JOIN experiment_inputs i ON i.experiment_id=e.id`
const models = `SELECT 'model',id,display_name,created_at,0 FROM model_catalog`
const activeStudies = `SELECT 'analysis',id,name,created_at,0 FROM study_jobs
    WHERE finished_at IS NULL AND json_extract(spec,'$.space')='model' AND json_extract(spec,'$.weights.id')`
const archived = "experiment_id IN (SELECT id FROM experiments WHERE archived=1)"

export function experimentRemoval(db: Database, id: string) {
  const e = getExperiment(db, id)
  const tasks = db
    .query<{ id: string; state: string }, [string]>("SELECT id,state FROM runs WHERE experiment_id=? ORDER BY number")
    .all(id)
  // 输入索引和已执行的配置可能同时指向同一权重，只列出一次引用它的实验。
  const dependencies = db
    .query<Dependency, [string]>(`WITH owned AS (SELECT id FROM runs WHERE experiment_id=?1)
    ${drafts} WHERE i.source_id IN owned AND e.id<>?1
    UNION ${experimentRef} JOIN runs r ON r.experiment_id=e.id
      WHERE e.id<>?1 AND (json_extract(r.config,'$.source_run_id') IN owned OR json_extract(r.config,'$.weight_run_id') IN owned)
    UNION ${models} WHERE source_id IN owned
    UNION ${activeStudies} IN owned
    UNION SELECT 'analysis',id,'进行中的域诊断',created_at,0 FROM domain_analyses WHERE source_id IN owned AND state IN ('queued','preparing')
    UNION SELECT 'run',id,name,created_at,0 FROM runs WHERE experiment_id=?1 AND finished_at IS NULL ORDER BY 1,4 DESC,2`)
    .all(id)
  const analyses = db
    .query<{ id: string }, [string]>(
      "SELECT id FROM domain_analyses WHERE source_id IN (SELECT id FROM runs WHERE experiment_id=?) ORDER BY id",
    )
    .all(id)
  const effects = ["永久删除实验及其配置修订。保留原始数据、数据集和划分。"]
  if (tasks.length) {
    effects.push(
      e.kind === "transfer"
        ? `同时删除此实验下 ${tasks.length} 项任务的结果、日志、权重和产物，包括已运行的对照。`
        : "同时删除本实验的结果、日志、权重和产物。",
    )
  }
  if (analyses.length) effects.push(`同时清理基于该实验的 ${analyses.length} 份域诊断。`)
  const preview: Removal = {
    name: e.name,
    effects,
    ...removalUsage(dependencies),
    key: fingerprint([id, e.revision, tasks, analyses, dependencies]),
    revision: e.revision,
  }
  return {
    preview,
    remove(key: string, archiving?: string) {
      confirm(preview, key)
      if (tasks.some((task) => task.id === archiving)) throw new UserError("请等待实验归档下载准备完成。", 409)
      db.run(
        `UPDATE experiment_inputs SET removed_input=?1,
           source_split_id=CASE WHEN kind='transfer' AND EXISTS(
             SELECT 1 FROM runs r WHERE r.experiment_id=experiment_inputs.experiment_id)
             THEN (SELECT split_id FROM runs WHERE id=experiment_inputs.source_id) END,
           source_id=NULL
         WHERE source_id IN (SELECT id FROM runs WHERE experiment_id=?2) AND ${archived}`,
        [e.name, id],
      )
      db.run("DELETE FROM client_dependencies WHERE experiment_id=?", [id])
      db.run("DELETE FROM experiment_revisions WHERE experiment_id=?", [id])
      db.run("DELETE FROM experiments WHERE id=?", [id])
      for (const task of tasks) {
        db.run("DELETE FROM domain_analyses WHERE source_id=?", [task.id])
        db.run("DELETE FROM client_rounds WHERE run_id=?", [task.id])
        db.run("DELETE FROM run_events WHERE run_id=?", [task.id])
        db.run("DELETE FROM runs WHERE id=?", [task.id])
        db.run("INSERT INTO pending_removals VALUES('run',?)", [task.id])
      }
      releaseSnapshots(db)
      return { name: e.name, tasks }
    },
  }
}

export function modelRemoval(db: Database, id: string) {
  const model = getModel(db, id)
  const dependencies = db
    .query<Dependency, [string]>(`
    ${drafts} WHERE i.asset_id=?1
    UNION ${experimentRef} JOIN runs r ON r.experiment_id=e.id WHERE json_extract(r.config,'$.model_asset_id')=?1
    UNION ${models} WHERE id=?1 AND finished_at IS NULL ORDER BY 1,4 DESC,2`)
    .all(id)
  const effects = ["移除模型登记、ONNX 文件和部署包。保留原训练权重和已有运行的结果。"]
  const preview: Removal = {
    name: model.displayName,
    effects,
    ...removalUsage(dependencies),
    key: fingerprint([id, model.name, model.state, dependencies]),
  }
  return {
    preview,
    remove(key: string) {
      confirm(preview, key)
      db.run(`UPDATE experiment_inputs SET removed_input=?,asset_id=NULL WHERE asset_id=? AND ${archived}`, [
        preview.name,
        id,
      ])
      db.run("DELETE FROM model_assets WHERE id=?", [id])
      db.run("INSERT INTO pending_removals VALUES('model',?)", [id])
      return preview.name
    },
  }
}

export function weightRemoval(db: Database, id: string) {
  const row = db.query<{ name: string }, [string]>("SELECT name FROM imported_weights WHERE id=?").get(id)
  if (!row) throw new UserError("没有找到导入的权重。", 404)
  const dependencies = db
    .query<Dependency, [string]>(`
    ${drafts} WHERE i.weight_id=?1
    UNION ${experimentRef} JOIN runs r ON r.experiment_id=e.id
      WHERE json_extract(r.config,'$.weight_run_id')=?1 OR json_extract(r.config,'$.source_run_id')=?1
    UNION ${models} WHERE weight_id=?1
    UNION ${activeStudies}=?1
    ORDER BY 1,4 DESC,2`)
    .all(id)
  const preview: Removal = {
    name: row.name,
    ...removalUsage(dependencies),
    key: fingerprint([id, row.name, dependencies]),
    effects: ["删除模型库中的权重、配置和缩放参数。你电脑上的原始文件不受影响。"],
  }
  return {
    preview,
    remove(key: string) {
      confirm(preview, key)
      db.run(`UPDATE experiment_inputs SET removed_input=?,weight_id=NULL WHERE weight_id=? AND ${archived}`, [
        preview.name,
        id,
      ])
      db.run("DELETE FROM imported_weights WHERE id=?", [id])
      db.run("INSERT INTO pending_removals VALUES('model',?)", [id])
      return row.name
    },
  }
}
