import type { Database } from "bun:sqlite"
import { readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import Ajv from "ajv"
import { type Prediction, predictionSchema } from "../../contracts/compute/training"
import { evaluationRole, isEvaluation } from "../../contracts/http/experiments"
import { type Artifact, type Estimate, expectedArtifacts, type RunDetail } from "../../contracts/http/runs"
import { UserError } from "../errors"
import type { Plan } from "../experiments/plan"
import { detail, transition } from "../runs/records"
import { checkedFile, inspect, storeArtifact } from "../storage/artifacts"
import { metrics, perClient } from "./metrics"

const valid = new Ajv().compile<Prediction[]>(predictionSchema)
const broken = () => new UserError("产物与本次运行不匹配，请核对文件完整性。", 409)

function estimates(run: RunDetail, plan: Plan, predictions: unknown): Estimate[] {
  const cells = plan.cells.filter((cell) => cell.role === evaluationRole(run.config))
  if (
    !valid(predictions) ||
    predictions.length !== cells.length ||
    cells.length !== run.counts[evaluationRole(run.config)]
  )
    throw broken()
  return cells.map(({ id, digest, name, group, eol, window, client, sourceId }, i) => {
    const row = predictions[i]
    if (!row || row.id !== id) throw broken()
    const { lower, upper } = row
    if (
      !isEvaluation(run.config) && run.config.mc_samples
        ? lower === null || upper === null || lower > upper
        : lower !== null || upper !== null
    )
      throw broken()
    return { ...row, client, sourceId, digest, name, group, window, actual: eol }
  })
}

function commit(db: Database, run: RunDetail, rows: Estimate[], files: Artifact[]) {
  const { id } = run
  const summary = metrics(rows, run.config.metrics)
  db.transaction(() => {
    db.run("UPDATE runs SET estimates=?,metrics=?,artifacts=? WHERE id=?", [
      JSON.stringify(rows),
      summary ? JSON.stringify(summary) : null,
      JSON.stringify(files),
      id,
    ])
    transition(
      db,
      id,
      "succeeded",
      !rows.length
        ? "训练已完成，已归档权重和学习曲线。本次未设置测试组。"
        : `已归档结果，完成 ${rows.length} 块电芯的预测，${summary?.evaluated ?? 0} 块有真值。`,
    )
  })()
}

/** Publish only closed, verified artifacts. A receipt allows recovery across the final SQLite commit. */
export async function publish(db: Database, id: string, dir: string, work: string, plan: Plan, signal: AbortSignal) {
  const run = await detail(db, id, { dir })
  if (
    run.state !== "evaluating" ||
    (!isEvaluation(run.config) &&
      run.trial?.method !== "direct" &&
      (!!run.bestEpoch !== !!run.counts.validation ||
        (run.history.length !== run.config.epochs &&
          !(
            run.config.components?.earlyStop &&
            run.bestEpoch &&
            run.history.length < run.config.epochs &&
            run.history.length >= run.bestEpoch
          )))) ||
    run.clientRounds.length !== run.epoch * run.clients.length ||
    run.testKey !== plan.testKey
  )
    throw broken()
  const content = await readFile(join(work, "predictions.json"), "utf8")
  const rows = estimates(run, plan, JSON.parse(content))
  const files: Artifact[] = []
  for (const name of expectedArtifacts(run)) {
    if (name.endsWith(".npz")) await storeArtifact(work, dir, name)
    if (name === "report.json") {
      const report = {
        run: id,
        config: run.config,
        trial: run.trial ?? undefined,
        ...(run.clients.length
          ? { clients: run.clients, clientRounds: run.clientRounds, clientMetrics: perClient(run.clients, rows) }
          : {}),
        environment: run.environment,
        testKey: run.testKey,
        parameters: run.parameters,
        mean: run.mean,
        scale: run.scale,
        bestEpoch: run.bestEpoch,
        history: run.history,
        weights: files.filter((a) => a.name.endsWith(".npz")),
        metrics: metrics(rows, run.config.metrics),
        estimates: rows,
      }
      await writeFile(join(dir, name), JSON.stringify(report, null, 2), { flag: "wx" })
    }
    files.push(await inspect(dir, name))
  }
  await writeFile(join(dir, "receipt.tmp"), JSON.stringify(files), { flag: "wx" })
  signal.throwIfAborted()
  await rename(join(dir, "receipt.tmp"), join(dir, "receipt.json"))
  signal.throwIfAborted()
  commit(db, run, rows, files)
}

export async function recoverReport(db: Database, id: string, dir: string) {
  const files: Artifact[] = JSON.parse(await readFile(join(dir, "receipt.json"), "utf8"))
  const run = await detail(db, id, { dir })
  const expected = expectedArtifacts(run)
  if (!Array.isArray(files) || files.length !== expected.length) throw broken()
  for (const [i, file] of files.entries()) {
    if (file.name !== expected[i]) throw broken()
    await checkedFile(dir, file)
  }
  const report = JSON.parse(await readFile(join(dir, "report.json"), "utf8"))
  if (
    report.run !== id ||
    report.testKey !== run.testKey ||
    report.estimates.length !== run.counts[evaluationRole(run.config)]
  )
    throw broken()
  commit(db, run, report.estimates, files)
}
