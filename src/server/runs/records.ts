import type { Database } from "bun:sqlite"
import { clientCounts } from "../../contracts/compute/federation"
import { type ClientRound, featureVersion, modelVersion } from "../../contracts/compute/training"
import { isTransfer, methodName, trials } from "../../contracts/compute/transfer"
import { extensionDigests } from "../../contracts/http/components"
import { type Devices, deviceName, deviceWarning } from "../../contracts/http/devices"
import type { Submission } from "../../contracts/http/experiments"
import { evaluationRole, isEvaluation, isOnnx } from "../../contracts/http/experiments"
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
import type { Trial } from "../../contracts/http/transfer"
import type { Config } from "../config"
import { UserError } from "../errors"
import { binding, bindingColumns, bindingJoin, type CountsRow, getExperiment, validated } from "../experiments/drafts"
import { planTraining } from "../experiments/plan"
import { perClient } from "../results/metrics"
import { eventSlice } from "./events"
import { readMetrics } from "./experiment"

type Row = Omit<Run, "clients" | "trial" | "counts" | "config" | "metrics"> &
  CountsRow & { clients: string | null; config: string; metrics: string | null; trial: string | null }
const select = `SELECT x.id,x.number,x.experiment_id AS experimentId,x.name,x.revision,x.config,x.state,x.trial,x.clients,
  x.prepared,x.reused,x.epoch,x.best_epoch AS bestEpoch,x.validation,x.created_at AS createdAt,
  x.started_at AS startedAt,x.finished_at AS finishedAt,x.metrics,x.message,x.test_key AS testKey,
  ${bindingColumns} FROM runs x ${bindingJoin}`

function decode(row: Row): Run {
  const result = binding(row)
  const clients: Run["clients"] = row.clients ? JSON.parse(row.clients) : []
  if (clients.length) result.counts = clientCounts(clients)
  const trial: Trial | null = row.trial ? JSON.parse(row.trial) : null
  const config = JSON.parse(row.config) as Run["config"]
  const targetPool = trial ? result.counts.train : undefined
  if (isEvaluation(config)) {
    const { counts } = result
    const unused = evaluationRole(config) === "test" ? "validation" : "test"
    counts.excluded += counts.train + counts[unused]
    counts.train = 0
    counts[unused] = 0
  } else if (trial) {
    const { counts } = result
    counts.excluded += counts.train - trial.trainCount
    counts.train = trial.trainCount
    if (trial.method === "direct") {
      counts.excluded += counts.validation
      counts.validation = 0
    }
  }
  return {
    ...result,
    targetPool,
    clients,
    trial,
    config,
    metrics: row.metrics ? JSON.parse(row.metrics) : null,
  }
}

export function listRuns(db: Database, page: number, experiment?: string, filter: HistoryFilter = {}) {
  const conditions: string[] = []
  const args: string[] = []
  if (experiment) {
    conditions.push("x.experiment_id=?")
    args.push(experiment)
  }
  if (filter.federated) conditions.push("json_array_length(x.clients)>0")
  if (filter.completed || filter.compatibleWith) conditions.push("x.state='succeeded'")
  if (filter.compatibleWith) {
    conditions.push("x.test_key=(SELECT test_key FROM runs WHERE id=?) AND json_array_length(x.estimates)>0")
    args.push(filter.compatibleWith)
  }
  const query = filter.search?.trim()
  if (query) {
    if (query.length > 100) throw new UserError("运行搜索最多支持 100 个字符。")
    if (/^r?\d+$/i.test(query)) {
      conditions.push("x.number=?")
      args.push(query.replace(/^r/i, ""))
    } else {
      conditions.push("instr(lower(x.name || ' ' || json_extract(x.config,'$.model')),lower(?))>0")
      args.push(query)
    }
  }
  const clause = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""
  const total =
    db.query<{ count: number }, string[]>(`SELECT count(*) AS count FROM runs x${clause}`).get(...args)?.count ?? 0
  const runs = db
    .query<Row, (number | string)[]>(
      `${select}${clause} ORDER BY ${filter.federated ? "(x.finished_at IS NULL) DESC," : ""}x.number DESC LIMIT 50 OFFSET ?`,
    )
    .all(...args, (page - 1) * 50)
    .map(decode)
  return { total, runs }
}

export function runSummary(db: Database, id: string) {
  const row = db.query<Row, [string]>(`${select} WHERE x.id=?`).get(id)
  if (!row) throw new UserError("未找到这条运行记录。", 404)
  return decode(row)
}

export function seriesEntries(db: Database, id: string): SeriesEntry[] {
  const run = runSummary(db, id)
  if (!run.trial) throw new UserError("该运行不属于迁移对照组。", 404)
  type Entry = Omit<SeriesEntry, "trial" | "metrics"> & { trial: string; metrics: string | null }
  return db
    .query<
      Entry,
      [string]
    >(`SELECT id,number,trial,metrics,epoch,best_epoch AS bestEpoch,validation,state,message,test_key AS testKey
    FROM runs WHERE trial IS NOT NULL AND json_extract(trial,'$.series')=? ORDER BY number`)
    .all(run.trial.series)
    .map((row) => ({ ...row, trial: JSON.parse(row.trial), metrics: row.metrics ? JSON.parse(row.metrics) : null }))
}

export function report(db: Database, id: string): RunReport {
  const run = runSummary(db, id)
  const row = db
    .query<
      {
        yaml: string
        environment: string
        estimates: string | null
        artifacts: string | null
        parameters: number | null
        mean: number | null
        scale: number | null
        sourceId: string
      },
      [string]
    >(`SELECT x.yaml,x.environment,x.estimates,x.artifacts,x.parameters,x.label_mean AS mean,x.label_scale AS scale,
    v.source_id AS sourceId FROM runs x JOIN split_versions s ON s.id=x.split_id
    JOIN dataset_versions v ON v.id=s.version_id WHERE x.id=?`)
    .get(id)
  if (!row) throw new UserError("运行缺少绑定的数据版本。", 409)
  const estimates: RunReport["estimates"] = row.estimates ? JSON.parse(row.estimates) : []
  return {
    ...run,
    ...row,
    environment: JSON.parse(row.environment),
    estimates,
    clientMetrics: perClient(run.clients, estimates),
    artifacts: row.artifacts ? JSON.parse(row.artifacts) : [],
  }
}

/** Comparison needs the archived outcomes, without the complete per-epoch trace. */
export async function detail(
  db: Database,
  id: string,
  options: { dir?: string; allEvents?: boolean } = {},
): Promise<RunDetail> {
  const run = report(db, id)
  const logs = eventSlice(db, id, { all: options.allEvents })
  // 每轮指标在实验目录的 metrics.jsonl 里
  const history: EpochRecord[] = options.dir ? await readMetrics(options.dir) : []
  const clientRounds = run.clients.length
    ? db
        .query<ClientRound, [string]>(
          `SELECT epoch,client,loss,local_mae AS localMAE,training,validation,test FROM client_rounds
     WHERE run_id=? ORDER BY epoch,client`,
        )
        .all(id)
    : []
  return { ...run, ...logs, history, clientRounds }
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

export function enqueue(
  db: Database,
  runtime: Pick<Config, "version" | "buildId">,
  devices: Devices,
  experimentId: string,
  input: Submission,
  selected: () => string,
) {
  const { key, revision } = input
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
  const draft = getExperiment(db, experimentId, revision)
  if (draft.archived) throw new UserError("请还原实验后再提交。", 409)
  const config = validated(db, draft.yaml, draft.name)
  if (draft.componentPins !== JSON.stringify(extensionDigests(config.extensions)))
    throw new UserError("组件源码有新版本，请重新核对并保存实验。", 409)
  const warning = deviceWarning(config.device, devices)
  if (warning) throw new UserError(warning, 409)
  const pythonEnvironment = selected()
  const { testKey, sourceModel, clients } = planTraining(db, config)
  const environment: RunEnvironment = {
    pythonEnvironment,
    application: runtime.version,
    buildId: runtime.buildId,
    features: featureVersion,
    model: isOnnx(config) ? config.model_sha256 : modelVersion,
    threads: 2,
    versions: null,
  }
  const id = crypto.randomUUID()
  const jobs = isTransfer(config) && sourceModel ? trials(config, id, sourceModel.source) : [null]
  const at = Date.now()
  return db.transaction(() => {
    const insert =
      db.query(`INSERT INTO runs(number,id,experiment_id,name,revision,submit_key,split_id,yaml,config,environment,
      test_key,created_at,state,message,trial,clients) VALUES((SELECT last_run FROM instance),?,?,?,?,?,?,?,?,?,?,?,'queued',?,?,?)`)
    for (const [index, trial] of jobs.entries()) {
      const runId = index === 0 ? id : crypto.randomUUID()
      const repeated = isTransfer(config) && (config.seed_repeats ?? 1) > 1 && trial?.method !== "direct"
      const name = trial
        ? `${draft.name} · ${methodName[trial.method]}${trial.trainCount ? ` · ${trial.trainCount} 块` : ""}${repeated ? ` · 种子 ${trial.seed}` : ""}`
        : draft.name
      const device = deviceName(config.device)
      const message = trial
        ? `迁移对照 ${index + 1}/${jobs.length}，源运行 R${trial.sourceNumber}，等待计算资源（${device}）。`
        : `等待计算资源（${device}）。`
      db.run("UPDATE instance SET last_run=last_run+1")
      insert.run(
        runId,
        experimentId,
        name,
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
  })()
}
