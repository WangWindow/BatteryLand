import type { Database } from "bun:sqlite"
import { isDeepStrictEqual } from "node:util"
import { clientSplits, isFederated } from "../../contracts/compute/federation"
import { featureVersion, modelVersion } from "../../contracts/compute/training"
import { isTransfer, sampleSizeMessage, transferSeeds, transferSizes } from "../../contracts/compute/transfer"
import {
  type ExperimentConfig,
  evaluationRole,
  isEvaluation,
  isOnnx,
  isWeightEvaluation,
  predictionRange,
} from "../../contracts/http/experiments"
import type { Participant } from "../../contracts/http/federation"
import type { RunReport } from "../../contracts/http/runs"
import type { Trial } from "../../contracts/http/transfer"
import { fingerprint } from "../data/catalog"
import { UserError } from "../errors"
import { resolveWeight } from "../models/checkpoints"
import { resolveGraph } from "../models/evaluation"
import { overlaps, weightSources } from "./lineage"
import { type InputCell, inputCell, partitionRows, sampledRows, snapshot, usable } from "./members"
import { resolveSource } from "./transfer"

/** 平台无法使用的电芯：EOL 不超过观察窗口，不参与本次实验。 */
export interface SkippedCell {
  name: string
  eol: number
  role: string
}

export interface Plan {
  clients?: Participant[]
  cells: InputCell[]
  skipped: SkippedCell[]
  datasetSignature: string
  splitSignature: string
  sourceModel?: Awaited<ReturnType<typeof resolveSource>>
  graph?: Awaited<ReturnType<typeof resolveGraph>>
  testKey: string
}

function evaluationKey(config: ExperimentConfig, cells: InputCell[]) {
  const { min, max } = predictionRange(config)
  const targets = cells
    .filter((c) => c.role === evaluationRole(config))
    .map((c) => [c.digest, c.eol])
    .sort()
  return fingerprint([
    featureVersion(config),
    config.target_task_type,
    config.early_cycles,
    targets,
    // A single observation is equivalent across versions. Older multi-window runs scored each window.
    ...(min === max ? [] : [{ min, max, aggregation: "mean_by_battery" }]),
    ...(evaluationRole(config) === "validation" ? ["validation"] : []),
  ])
}

function verifySize(total: number, config: ExperimentConfig) {
  const channels = config.platform?.factory.channels?.length ?? 3
  if (
    total * config.early_cycles * config.points_per_cycle * channels * Float32Array.BYTES_PER_ELEMENT >
    512 * 1024 ** 2
  )
    throw new UserError("本次输入张量超过 512 MiB，请减少成员、观察圈数或采样点。", 413)
}

const groupNames: Record<string, string> = { train: "训练", validation: "验证", test: "测试" }

async function planPartition(
  db: Database,
  dataDir: string,
  config: ExperimentConfig,
  split: ReturnType<typeof snapshot>,
  trial?: Trial | null,
) {
  const transfer = isTransfer(config)
  const inference = isEvaluation(config) || trial?.method === "direct"
  const role = evaluationRole(config)
  const sourceModel = transfer
    ? await resolveSource(db, dataDir, config)
    : isWeightEvaluation(config)
      ? await resolveWeight(db, dataDir, config)
      : undefined
  const graph = isOnnx(config) ? await resolveGraph(db, dataDir, config) : undefined
  const origin = isWeightEvaluation(config) ? config.weight_run_id : graph?.sourceId
  if (origin) {
    const sources = weightSources(db, origin)
    const collisions = overlaps(db, sources, config.split_id, "inference", role).get(config.split_id)
    if (collisions)
      throw new UserError(`有 ${collisions} 块所选电芯曾参与该模型的训练或验证，请选择独立的评估组。`, 422)
  }
  const rows = partitionRows(db, split.versionId, split.splitId, inference ? role : undefined)
  const total = inference ? split.counts[role] : split.counts.train + split.counts.validation + split.counts.test
  if (rows.length !== total) throw new UserError("划分与数据集成员不一致。", 409)
  // 平台会跳过 EOL 不超过观察窗口的电芯：它们不参与本次实验，也不计入下面的各项检查
  const skipped: SkippedCell[] = []
  const kept = rows.filter((row) => {
    if (usable(row, config.early_cycles)) return true
    if (row.eol !== null) skipped.push({ name: row.name, eol: row.eol, role: row.role })
    return false
  })
  const has = (group: string) => kept.some((cell) => cell.role === group)
  const available = kept.filter((cell) => cell.role === "train").length
  const sizes = transfer ? transferSizes(config, available) : [available]
  const limit = trial?.trainCount ?? Math.max(...sizes)
  // 某一组电芯全部因观察窗口被排除时，说明原因
  const lost = (group: string) => !has(group) && skipped.some((cell) => cell.role === group)
  const windowIssue = (group: string) => {
    const action = inference ? "请选择观察窗口更短的模型或更换评估数据。" : "请缩短观察窗口或更换划分。"
    return `${groupNames[group]}组电芯的 EOL 均不超过当前观察窗口（${config.early_cycles} 条）。${action}`
  }
  if (inference && !kept.length)
    throw new UserError(
      lost(role)
        ? windowIssue(role)
        : `划分中没有${role === "validation" ? "验证" : "测试"}电芯。请修改 evaluation_role 或更换划分。`,
      422,
    )
  if (!inference && !isEvaluation(config)) {
    if (transfer && limit > available) throw new UserError(sampleSizeMessage(limit, available), 422)
    if (
      !isFederated(config) &&
      config.components?.earlyStop &&
      config.components.earlyStop.enabled !== false &&
      !has("validation")
    )
      throw new UserError(
        lost("validation") ? windowIssue("validation") : "earlystop 需要验证组。可关闭提前停止或更换划分。",
        422,
      )
  }
  if (!inference && !has("train"))
    throw new UserError(
      lost("train") ? windowIssue("train") : "训练至少需要一块训练电芯。只有验证组或测试组时，请选择模型评估。",
      422,
    )
  if (transfer && !inference) {
    const missing = (["train", "validation", "test"] as const).filter((group) => !has(group))
    if (missing.length) {
      const why = missing.filter(lost).map(windowIssue)
      throw new UserError(
        `迁移对比实验需要训练、验证和测试电芯，请另存一份完整划分。${why.length ? ` ${why.join(" ")}` : ""}`,
        422,
      )
    }
  }
  const held = kept.length - available
  verifySize(inference ? kept.length : limit + held, config)
  const participants =
    transfer && !inference
      ? sampledRows(kept, limit, trial ? [trial.seed ?? config.seed] : transferSeeds(config))
      : kept
  const cells = participants.map((row) => inputCell(config, row))
  return { cells, sourceModel, graph, skipped }
}

/** A client may own a subset of a version. Only participating cells can conflict. */
export async function planTraining(
  db: Database,
  dataDir: string,
  config: ExperimentConfig,
  trial?: Trial | null,
  historical = false,
): Promise<Plan> {
  const primary = snapshot(db, config.split_id, historical)
  if (primary.versionId !== config.dataset_version_id) throw new UserError("该划分不属于所选数据集版本。", 422)
  if (!isFederated(config)) {
    const part = await planPartition(db, dataDir, config, primary, trial)
    return {
      ...part,
      testKey: evaluationKey(config, part.cells),
      datasetSignature: primary.datasetSignature,
      splitSignature: primary.splitSignature,
    }
  }
  const keys = clientSplits(config)
  if (new Set(keys).size !== keys.length) throw new UserError("不同客户端需要使用不同划分。", 422)
  const clients = keys.map((id, i) => ({
    client: i + 1,
    ...(i ? snapshot(db, id, historical) : primary),
  }))
  const conflicts = overlaps(db, keys, keys, "clients")
  const cells: InputCell[] = []
  const names = new Set<string>()
  const skipped: SkippedCell[] = []
  for (const participant of clients) {
    const { client } = participant
    const shared = conflicts.get(participant.splitId)
    if (shared)
      throw new UserError(`客户端 ${client} 有 ${shared} 块电芯与其他客户端重复，请核对文件、内容摘要和电芯编号。`, 422)
    const part = await planPartition(db, dataDir, config, participant)
    verifySize(cells.length + part.cells.length, config)
    for (const cell of part.cells) {
      if (names.has(cell.name)) throw new UserError(`客户端 ${client} 的 ${cell.name} 与其他客户端重名。`, 422)
      names.add(cell.name)
      cells.push({ ...cell, client })
    }
    for (const cell of part.skipped) {
      if (cell.role === "train" || cell.role === "validation" || cell.role === "test") {
        participant.counts[cell.role]--
        participant.counts.excluded++
      }
    }
    skipped.push(...part.skipped)
  }
  return {
    clients,
    cells,
    skipped,
    testKey: evaluationKey(config, cells),
    datasetSignature: fingerprint(clients.map((c) => c.datasetSignature)),
    splitSignature: fingerprint(clients.map((c) => c.splitSignature)),
  }
}

/** Rebuild the submitted binding using the same rules for execution and retrospective checks. */
export async function restorePlan(db: Database, dataDir: string, run: RunReport): Promise<Plan> {
  const { config, environment } = run
  if (
    environment.features !== featureVersion(config) ||
    environment.model !== (isOnnx(config) ? config.model_sha256 : modelVersion)
  )
    throw new UserError("当前模型或预处理版本与提交时不一致，请使用原版本。", 409)
  const plan = await planTraining(db, dataDir, config, run.trial, true)
  // A display-name edit changes neither the members nor their frozen identities.
  const identity = ({ dataset: _name, ...rest }: Participant) => rest
  if (!isDeepStrictEqual(run.clients.map(identity), (plan.clients ?? []).map(identity)))
    throw new UserError("客户端划分已变化，请核对本次输入。", 409)
  if (run.testKey !== plan.testKey) throw new UserError("本次评估范围与提交记录不符，请重新确认输入。", 409)
  return plan
}
