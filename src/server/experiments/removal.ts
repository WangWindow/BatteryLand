import type { Database } from "bun:sqlite"
import type { Reference, Removal } from "../../contracts/http/removal"
import { fingerprint } from "../data/catalog"
import { releaseSnapshots } from "../data/removal"
import { UserError } from "../errors"
import { getModel } from "../models/catalog"
import { runSummary } from "../runs/records"
import { getExperiment } from "./drafts"

function confirm(preview: Removal, key: string) {
  if (preview.key !== key) throw new UserError("内容或引用已经变化，请刷新后重新确认。", 409)
  const use = preview.blocked[0]
  if (use) throw new UserError(`「${use.name}」仍在使用此项，请先处理关联任务或更改实验输入。`, 409)
}

const runs = `SELECT 'run' AS kind,id,'R'||number||' · '||name AS name FROM runs`
const drafts = `SELECT 'experiment' AS kind,e.id,e.name FROM experiments e JOIN experiment_inputs i ON i.experiment_id=e.id`

export function experimentRemoval(db: Database, id: string) {
  const e = getExperiment(db, id)
  const blocked = db
    .query<Reference, [string]>(`${runs} WHERE experiment_id=? AND finished_at IS NULL ORDER BY number`)
    .all(id)
  const effects = [`删除实验和全部 ${e.revision} 次修订，解除数据划分和模型的引用。`]
  if (e.runs) effects.push(`保留 ${e.runs} 条独立运行记录及其结果、日志和产物。可从「运行」单独管理。`)
  else effects.push("保留数据集、划分和模型。")
  const preview: Removal = {
    name: e.name,
    effects,
    blocked,
    key: fingerprint([id, e.revision, e.runs, e.runId, blocked]),
    revision: e.revision,
  }
  return {
    preview,
    remove(key: string) {
      confirm(preview, key)
      db.run("DELETE FROM client_dependencies WHERE experiment_id=?", [id])
      db.run("DELETE FROM experiment_revisions WHERE experiment_id=?", [id])
      db.run("DELETE FROM experiments WHERE id=?", [id])
      releaseSnapshots(db)
    },
  }
}

export function runRemoval(db: Database, id: string) {
  const run = runSummary(db, id)
  const name = `R${run.number} · ${run.name}`
  const blocked = db
    .query<Reference, [string]>(`
    ${drafts} WHERE i.source_id=?1
    UNION ALL ${runs} WHERE json_extract(config,'$.source_run_id')=?1 OR json_extract(config,'$.weight_run_id')=?1
    UNION ALL SELECT 'model',id,name FROM model_assets WHERE source_id=?1
    UNION ALL SELECT 'weight',id,name FROM weight_assets WHERE source_id=?1
    UNION ALL SELECT 'analysis',id,'进行中的域诊断' FROM domain_analyses WHERE source_id=?1 AND state IN ('queued','preparing')
    UNION ALL ${runs} WHERE id=?1 AND finished_at IS NULL ORDER BY 1,2`)
    .all(id)
  const analyses = db
    .query<{ id: string }, [string]>("SELECT id FROM domain_analyses WHERE source_id=? ORDER BY id")
    .all(id)
  const effects = ["永久删除本次运行的结果、日志、配置快照、权重和其他产物。保留实验和其他运行。"]
  if (analyses.length) effects.push(`同时清理基于该运行的 ${analyses.length} 份域诊断。`)
  if (run.trial) effects.push("迁移对照中将缺少这一项。")
  const preview: Removal = { name, effects, blocked, key: fingerprint([id, run.state, analyses, blocked]) }
  return {
    preview,
    remove(key: string) {
      confirm(preview, key)
      db.run("DELETE FROM domain_analyses WHERE source_id=?", [id])
      db.run("DELETE FROM client_rounds WHERE run_id=?", [id])
      db.run("DELETE FROM run_events WHERE run_id=?", [id])
      db.run("DELETE FROM epochs WHERE run_id=?", [id])
      db.run("DELETE FROM runs WHERE id=?", [id])
      db.run("INSERT INTO pending_removals VALUES('run',?)", [id])
      releaseSnapshots(db)
    },
  }
}

export function modelRemoval(db: Database, id: string) {
  const model = getModel(db, id)
  const blocked = db
    .query<Reference, [string]>(`
    ${drafts} WHERE i.asset_id=?1
    UNION ALL ${runs} WHERE json_extract(config,'$.model_asset_id')=?1 AND finished_at IS NULL
    UNION ALL SELECT 'model',id,name FROM model_assets WHERE id=?1 AND finished_at IS NULL ORDER BY 1,2`)
    .all(id)
  const effects = ["移除模型登记、ONNX 文件和部署包。保留原训练权重和已有运行的结果。"]
  const preview: Removal = {
    name: model.name,
    effects,
    blocked,
    key: fingerprint([id, model.name, model.state, blocked]),
  }
  return {
    preview,
    remove(key: string) {
      confirm(preview, key)
      db.run("DELETE FROM model_assets WHERE id=?", [id])
      db.run("INSERT INTO pending_removals VALUES('model',?)", [id])
    },
  }
}
