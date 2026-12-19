import type { Database } from "bun:sqlite"
import { isDeepStrictEqual } from "node:util"
import { isFederated } from "../../contracts/compute/federation"
import { isEvaluation } from "../../contracts/http/experiments"
import type { RunCheck, RunReport } from "../../contracts/http/runs"
import type { EnvironmentStatus } from "../../contracts/http/signals"
import type { Config } from "../config"
import { readableError } from "../data/cells"
import type { Signals } from "../data/signals"
import { UserError } from "../errors"
import { type Plan, restorePlan } from "../experiments/plan"
import { verifiedArtifacts } from "./archive"
import { inputWeights } from "./inputs"

interface Snapshot extends Pick<Plan, "datasetSignature" | "splitSignature"> {
  run: string
  cells: Pick<Plan["cells"][number], "id" | "digest" | "role" | "client" | "eol">[]
}

function matchSnapshot(snapshot: Snapshot, run: RunReport, plan: Plan) {
  if (
    snapshot.run !== run.id ||
    snapshot.datasetSignature !== plan.datasetSignature ||
    snapshot.splitSignature !== plan.splitSignature ||
    snapshot.cells?.length !== plan.cells.length ||
    !plan.cells.every((cell, index) => {
      const item = snapshot.cells[index]
      return (
        item?.id === cell.id &&
        item.role === cell.role &&
        item.digest === cell.digest &&
        item.client === cell.client &&
        (cell.role === "test" || isEvaluation(run.config) ? item.eol === undefined : item.eol === cell.eol)
      )
    })
  )
    throw new UserError("当前重建的成员、划分或采样顺序与归档上下文不一致。请使用原版本和备份。", 409)
}

function dependencies(versions: EnvironmentStatus["versions"], config: RunReport["config"]) {
  if (!versions) return versions
  const { python, numpy, polars, onnx, onnxruntime, torch, cuda, flower } = versions
  if (config.model === "ONNX") return { python, numpy, polars, onnx, onnxruntime }
  return { python, numpy, polars, torch, cuda, ...(isFederated(config) && { flower }) }
}

function environmentNotes(config: Config, status: EnvironmentStatus, run: RunReport) {
  const notes: string[] = []
  const { application, buildId, versions } = run.environment
  if (application !== config.version) notes.push(`原版本为 ${application}，当前为 ${config.version}。`)
  if (buildId && buildId !== config.buildId) notes.push(`原构建为 ${buildId}，当前为 ${config.buildId}。`)
  if (!status.versions) notes.push("计算环境尚未就绪，未核对 Python 依赖。")
  else if (!isDeepStrictEqual(dependencies(status.versions, run.config), dependencies(versions, run.config)))
    notes.push("计算依赖与归档的版本记录不同。")
  return notes
}

/** No environment setup, PKL decoding or cache mutation. Yield bounded progress on long reads. */
export async function* verifyRun(
  db: Database,
  config: Config,
  signals: Signals,
  status: EnvironmentStatus,
  run: RunReport,
  signal: AbortSignal,
): AsyncGenerator<RunCheck> {
  const { train, validation, test } = run.counts
  const total = train + validation + test
  const notes = environmentNotes(config, status, run)
  let checked = 0
  const update = (message: string, state: RunCheck["state"] = "checking"): RunCheck => ({
    message,
    state,
    checked,
    total,
    notes,
    at: Date.now(),
  })
  try {
    yield update("正在核对归档文件和 SHA-256…")
    const files = await verifiedArtifacts(config.dataDir, run, signal)
    const snapshot = await files.get("context.json")?.json()
    if (!snapshot)
      throw new UserError(
        run.environment.engine === "deeplatform"
          ? "此运行由 deeplatform 执行，运行目录里没有可供逐块核对的输入快照。"
          : "缺少实验上下文，请核对备份。",
        409,
      )
    const plan = restorePlan(db, run)
    matchSnapshot(snapshot, run, plan)
    yield update("正在核对数据划分、输入权重与寿命标签…")
    await inputWeights(db, config.dataDir, run, plan)
    await signals.verifyLabels(plan.cells, signal)
    let last = -Infinity
    for (const cell of plan.cells) {
      signal.throwIfAborted()
      if (performance.now() - last > 200) {
        last = performance.now()
        yield update(`正在核对 ${cell.group}/${cell.name}`)
      }
      try {
        const { digest } = await signals.withCell(cell.sourceId, cell.liveId, async () => undefined, signal)
        if (digest !== cell.digest) throw new UserError("内容与归档摘要不符，请核对原始文件。", 409)
        checked++
      } catch (error) {
        throw new UserError(`${cell.group}/${cell.name} · ${readableError(error).message}`, 409)
      }
    }
    yield update(`${checked} 块电芯的输入、标签和 ${files.size} 个归档文件已核对。`, "verified")
  } catch (error) {
    if (signal.aborted) return
    yield update(
      error instanceof UserError ? error.message : "核对未完成，请检查原始数据、归档文件和持久目录。",
      "failed",
    )
  }
}
