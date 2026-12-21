import type { Database } from "bun:sqlite"
import { featureVersion, modelVersion } from "../../contracts/compute/training"
import {
  controlTrial,
  defaultSeedRepeats,
  isControl,
  isTransfer,
  matchesControl,
  methodName,
  trials,
} from "../../contracts/compute/transfer"
import { extensionDigests, samePins } from "../../contracts/http/components"
import { type Devices, deviceName, deviceWarning } from "../../contracts/http/devices"
import type { ExperimentConfig, Submission } from "../../contracts/http/experiments"
import { isOnnx, missingInputs, samePredictionRange } from "../../contracts/http/experiments"
import type {
  EpochRecord,
  HistoryFilter,
  Run,
  RunDetail,
  RunEnvironment,
  RunReport,
  RunState,
  SeriesEntry,
} from "../../contracts/http/runs"
import type { ControlRequest, Trial } from "../../contracts/http/transfer"
import type { Config } from "../config"
import { UserError } from "../errors"
import { editableExperiment, getExperiment, validated } from "../experiments/drafts"
import { planTraining, restorePlan } from "../experiments/plan"
import { runDirectory } from "../storage/artifacts"
import { eventSlice } from "./events"
import { estimates, files, scalers as labelScalers, history as metrics, outcome, summarize } from "./outcome"
import { decodeRun, type Row, runSelect } from "./rows"

export async function listRuns(
  db: Database,
  dataDir: string,
  page: number,
  experiment?: string,
  filter: HistoryFilter = {},
) {
  const conditions: string[] = []
  const args: string[] = []
  if (experiment) {
    conditions.push("x.experiment_id=?")
    args.push(experiment)
  }
  if (filter.federated) conditions.push("json_array_length(x.clients)>0")
  if (filter.completed || filter.compatibleWith || filter.compareTo) conditions.push("x.state='succeeded'")
  if (filter.compareTo) {
    conditions.push("x.id<>?")
    args.push(filter.compareTo)
  }
  const reference = filter.compatibleWith ? runSummary(db, filter.compatibleWith) : undefined
  if (reference) {
    conditions.push("x.test_key=?")
    args.push(reference.testKey)
  }
  const query = filter.search?.trim()
  if (query) {
    if (query.length > 100) throw new UserError("实验搜索最多支持 100 个字符。")
    const nameMatch = "instr(lower(x.name || ' ' || json_extract(x.config,'$.model')),lower(?))>0"
    const legacyNumber = /^r(\d+)$/i.exec(query)?.[1]
    conditions.push(legacyNumber ? `(${nameMatch} OR x.number=?)` : nameMatch)
    args.push(query)
    if (legacyNumber) args.push(legacyNumber)
  }
  const clause = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""
  const order = `ORDER BY ${filter.federated ? "(x.finished_at IS NULL) DESC," : ""}x.number DESC`
  const offset = (page - 1) * 50
  // 先筛出有预测的候选项。只为本页解析 YAML、统计可用电芯和读取训练曲线。
  // test_key identifies the cells and input width. Historical keys omit the masks used to score them.
  const columns = reference ? "x.id,x.config" : "x.id"
  const candidates = db
    .query<{ id: string; config?: string }, string[]>(`SELECT ${columns} FROM runs x${clause} ${order}`)
    .all(...args)
  const ids: string[] = []
  let total = 0
  for (const { id, config } of candidates) {
    if (reference && config && !samePredictionRange(reference.config, JSON.parse(config))) continue
    if (
      (filter.compatibleWith || filter.compareTo) &&
      !(await outcome(runDirectory(dataDir, id)))?.test_predictions.length
    )
      continue
    if (total >= offset && ids.length < 50) ids.push(id)
    total++
  }
  const rows = db
    .query<Row, [string]>(`${runSelect} WHERE x.id IN (SELECT value FROM json_each(?)) ${order}`)
    .all(JSON.stringify(ids))
  const runs: Run[] = []
  for (const row of rows) runs.push(await summarize(decodeRun(row), runDirectory(dataDir, row.id)))
  return { total, runs }
}

/** 只看数据库的运行记录：队列、取消和删除用，不含指标。 */
export function runSummary(db: Database, id: string): Run {
  const row = db.query<Row, [string]>(`${runSelect} WHERE x.id=?`).get(id)
  if (!row) throw new UserError("未找到这条运行记录。", 404)
  return decodeRun(row)
}

export async function seriesEntries(db: Database, dataDir: string, id: string): Promise<SeriesEntry[]> {
  const run = runSummary(db, id)
  if (!run.trial) throw new UserError("该运行不属于迁移对照组。", 409)
  const rows = db.query<Row, [string]>(`${runSelect} WHERE x.experiment_id=? ORDER BY x.number`).all(run.experimentId)
  const tasks: SeriesEntry[] = []
  // 对照表不需要逐电芯预测、文件树或日志。只读取已完成任务的指标。
  for (const row of rows) {
    const task = decodeRun(row)
    tasks.push(pick(task.state === "succeeded" ? await summarize(task, runDirectory(dataDir, task.id)) : task))
  }
  return tasks
}

function pick(run: Run): SeriesEntry {
  const { id, number, trial, metrics, bestEpoch, epoch, validation, validationMetrics, state, message, testKey } = run
  return { id, number, trial, metrics, bestEpoch, epoch, validation, validationMetrics, state, message, testKey }
}

export async function runHeader(db: Database, id: string, dir: string) {
  const row = db.query<Row, [string]>(`${runSelect} WHERE x.id=?`).get(id)
  if (!row) throw new UserError("未找到这条运行记录。", 404)
  const run = await summarize(decodeRun(row), dir)
  return {
    ...run,
    yaml: row.yaml,
    environment: JSON.parse(row.environment) as RunEnvironment,
    sourceId: row.sourceId,
  }
}

/** Only a full report needs the partition members and the recursive artifact listing. */
export async function report(db: Database, id: string, dir: string): Promise<RunReport> {
  const run = await runHeader(db, id, dir)
  const [scalers, predictions, artifacts] = await Promise.all([labelScalers(dir), estimates(db, run, dir), files(dir)])
  return {
    ...run,
    estimates: predictions,
    artifacts,
    mean: scalers?.mean ?? null,
    scale: scalers?.scale ?? null,
  }
}

/** Comparison needs the archived outcomes and the per-epoch metrics of the experiment directory. */
export async function detail(
  db: Database,
  id: string,
  options: { dir: string; allEvents?: boolean },
): Promise<RunDetail> {
  const run = await report(db, id, options.dir)
  const logs = eventSlice(db, id, { all: options.allEvents })
  const history: EpochRecord[] = ((await metrics(options.dir)) ?? []).map((item, index) =>
    item.stage ? { ...item, epoch: index + 1 } : item,
  )
  return { ...run, ...logs, history }
}

function event(db: Database, id: string, state: RunState, message: string, at: number) {
  db.run("INSERT INTO run_events(run_id,at,state,message) VALUES (?,?,?,?)", [id, at, state, message])
}

export function transition(db: Database, id: string, state: RunState, message: string) {
  db.transaction(() => {
    const at = Date.now()
    const completed = ["succeeded", "failed", "interrupted", "cancelled"].includes(state)
    const result = db.run(
      `UPDATE runs SET state=?,message=?,finished_at=?,started_at=coalesce(started_at,?)
      WHERE id=? AND finished_at IS NULL`,
      [state, message, completed ? at : null, state === "preparing" ? at : null, id],
    )
    if (!result.changes) throw new UserError("任务已结束。", 409)
    event(db, id, state, message, at)
  })()
}

export async function enqueue(
  db: Database,
  runtime: Pick<Config, "version" | "buildId">,
  devices: Devices,
  experimentId: string,
  input: Submission,
  preflight: (config: ExperimentConfig) => Promise<string>,
  dataDir: string,
) {
  const { key, revision } = input
  function replay() {
    const existing = db
      .query<{ id: string; revision: number; experiment: string }, [string]>(
        "SELECT id,revision,experiment_id AS experiment FROM runs WHERE submit_key=?",
      )
      .get(key)
    if (existing) {
      if (existing.revision !== revision || experimentId !== existing.experiment)
        throw new UserError("提交标识已用于另一份配置。", 409)
      return { run: runSummary(db, existing.id), newRun: false }
    }
  }
  const previous = replay()
  if (previous) return previous
  const draft = editableExperiment(db, experimentId, revision)
  const config = await validated(db, dataDir, draft.yaml, draft.name)
  if (!samePins(draft.componentPins, extensionDigests(config.extensions)))
    throw new UserError("组件源码有新版本，请重新核对并保存实验。", 409)
  const warning = deviceWarning(config.device, devices)
  if (warning) throw new UserError(warning, 409)
  const { testKey, sourceModel, clients, skipped, cells } = await planTraining(db, dataDir, config)
  // Validate the environment before a one-shot experiment becomes immutable.
  const pythonEnvironment = await preflight(config)
  // 排队记录里说明哪些电芯不参与，运行页的计数按实际参与的电芯显示
  const excluded = skipped.length ? `${skipped.length} 块 EOL 不超过观察窗口的电芯不参与本次运行。` : ""
  const environment: RunEnvironment = {
    pythonEnvironment,
    application: runtime.version,
    buildId: runtime.buildId,
    features: featureVersion(config),
    model: isOnnx(config) ? config.model_sha256 : modelVersion,
    threads: 2,
    versions: null,
  }
  const id = crypto.randomUUID()
  const jobs =
    isTransfer(config) && sourceModel
      ? trials(config, id, sourceModel.source, cells.filter((cell) => cell.role === "train").length)
      : [null]
  const at = Date.now()
  return db
    .transaction(() => {
      // 预检期间其他标签页可能已经保存或提交。相同请求返回原结果，其他提交不能再排队。
      const accepted = replay()
      if (accepted) return accepted
      editableExperiment(db, experimentId, revision)
      const insert =
        db.query(`INSERT INTO runs(number,id,experiment_id,name,revision,submit_key,split_id,yaml,config,environment,
      test_key,created_at,state,message,trial,clients) VALUES((SELECT last_run FROM instance),?,?,?,?,?,?,?,?,?,?,?,'queued',?,?,?)`)
      for (const [index, trial] of jobs.entries()) {
        const runId = index === 0 ? id : crypto.randomUUID()
        const repeated =
          isTransfer(config) && (config.seed_repeats ?? defaultSeedRepeats) > 1 && trial?.method !== "direct"
        const name = [draft.name]
        if (trial) {
          const strategy = methodName[trial.method]
          if (!draft.name.endsWith(` · ${strategy}`)) name.push(strategy)
          if (trial.trainCount) name.push(`${trial.trainCount} 块`)
          if (repeated) name.push(`种子 ${trial.seed}`)
        }
        const device = deviceName(config.device)
        const message = trial
          ? `迁移微调${jobs.length > 1 ? ` ${index + 1}/${jobs.length}` : ""}，源实验「${sourceModel?.source.name}」，等待计算资源（${device}）。${excluded}`
          : `等待计算资源（${device}）。${excluded}`
        db.run("UPDATE instance SET last_run=last_run+1")
        insert.run(
          runId,
          experimentId,
          name.join(" · "),
          revision,
          index === 0 ? key : crypto.randomUUID(),
          config.split_id,
          draft.yaml,
          JSON.stringify(config),
          JSON.stringify(environment),
          testKey,
          at,
          message,
          trial ? JSON.stringify(trial) : null,
          clients ? JSON.stringify(clients) : null,
        )
        event(db, runId, "queued", message, at)
      }
      return { run: runSummary(db, id), newRun: true }
    })
    .immediate()
}

/** 对照只继承已完成微调的冻结配置，客户端不能替换划分、权重、采样数或种子。 */
export async function enqueueControl(
  db: Database,
  runtime: Pick<Config, "version" | "buildId" | "dataDir">,
  devices: Devices,
  id: string,
  input: ControlRequest,
  preflight: (config: ExperimentConfig) => Promise<string>,
) {
  const main = runSummary(db, id)
  if (!isTransfer(main.config) || !main.trial || isControl(main.trial) || main.state !== "succeeded")
    throw new UserError("请从已完成的微调结果添加对照。", 409)
  const { config, experimentId } = main
  const trial = controlTrial(main.trial, input.method, config.seed)
  function existing() {
    const experiment = getExperiment(db, experimentId)
    if (experiment.archived) throw new UserError("还原归档实验后才能添加对照。", 409)
    const missing = missingInputs(experiment)
    if (missing) throw new UserError(`${missing}，无法追加对照。`, 409)
    if (experiment.running) throw new UserError("等待微调任务结束后再添加对照。", 409)
    const jobs = db
      .query<{ id: string; trial: string; state: RunState }, [string]>(
        "SELECT id,trial,state FROM runs WHERE experiment_id=? AND trial IS NOT NULL ORDER BY number DESC",
      )
      .all(experimentId)
    const match = jobs.find((row) => matchesControl(JSON.parse(row.trial) as Trial, trial, config.seed))
    if (match && (match.id !== input.retryOf || !["cancelled", "interrupted", "failed"].includes(match.state)))
      return { run: runSummary(db, match.id), newRun: false }
    if (!match && input.retryOf) throw new UserError("原对照已不存在，请刷新后重试。", 409)
  }
  const previous = existing()
  if (previous) return previous
  const warning = deviceWarning(config.device, devices)
  if (warning) throw new UserError(warning, 409)
  const frozen = await report(db, id, runDirectory(runtime.dataDir, id))
  await restorePlan(db, runtime.dataDir, { ...frozen, trial })
  const pythonEnvironment = await preflight(config)
  return db
    .transaction(() => {
      // 在输入核对期间，另一个页面也可能已经添加了同一项对照。
      const current = existing()
      if (current) return current
      const environment: RunEnvironment = {
        application: runtime.version,
        buildId: runtime.buildId,
        features: featureVersion(config),
        model: modelVersion,
        pythonEnvironment,
        threads: frozen.environment.threads,
        versions: null,
      }
      const runId = crypto.randomUUID()
      const name = `${main.experimentName} · ${methodName[trial.method]}${trial.trainCount ? ` · ${trial.trainCount} 块 · 种子 ${trial.seed}` : ""}`
      const message = `${methodName[trial.method]}，等待计算资源（${deviceName(config.device)}）。`
      const at = Date.now()
      db.run("UPDATE instance SET last_run=last_run+1")
      db.run(
        `INSERT INTO runs(number,id,experiment_id,name,revision,submit_key,split_id,yaml,config,environment,
        test_key,created_at,state,message,trial)
      SELECT (SELECT last_run FROM instance),?,experiment_id,?,revision,?,split_id,yaml,config,?,test_key,?,'queued',?,?
        FROM runs WHERE id=? AND state='succeeded'`,
        [runId, name, crypto.randomUUID(), JSON.stringify(environment), at, message, JSON.stringify(trial), id],
      )
      event(db, runId, "queued", message, at)
      return { run: runSummary(db, runId), newRun: true }
    })
    .immediate()
}
