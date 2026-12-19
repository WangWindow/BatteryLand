import type { Database } from "bun:sqlite"
import { isDeepStrictEqual } from "node:util"
import { clientSplits, isFederated } from "../../contracts/compute/federation"
import { featureVersion, modelVersion } from "../../contracts/compute/training"
import { isTransfer, transferSeeds } from "../../contracts/compute/transfer"
import { missingGroups } from "../../contracts/http/datasets"
import {
  type ExperimentConfig,
  evaluationRole,
  isEvaluation,
  isOnnx,
  isWeightEvaluation,
} from "../../contracts/http/experiments"
import type { Participant } from "../../contracts/http/federation"
import type { RunReport } from "../../contracts/http/runs"
import type { Trial } from "../../contracts/http/transfer"
import { fingerprint } from "../data/catalog"
import { UserError } from "../errors"
import { resolveAsset } from "../models/catalog"
import { resolveWeight } from "../models/checkpoints"
import { modelSources, overlaps, weightSources } from "./lineage"
import { type InputCell, inputCell, partitionRows, sampledRows, snapshot } from "./members"
import { resolveSource } from "./transfer"

export interface Plan {
  clients?: Participant[]
  cells: InputCell[]
  datasetSignature: string
  splitSignature: string
  sourceModel?: Awaited<ReturnType<typeof resolveSource>>
  testKey: string
}

function evaluationKey(config: ExperimentConfig, cells: InputCell[]) {
  const targets = cells
    .filter((c) => c.role === evaluationRole(config))
    .map((c) => [c.digest, c.eol])
    .sort()
  return fingerprint([
    featureVersion,
    config.target_task_type,
    config.early_cycles,
    targets,
    ...(evaluationRole(config) === "validation" ? ["validation"] : []),
  ])
}

function verifySize(total: number, config: ExperimentConfig) {
  if (total * config.early_cycles * config.points_per_cycle * 3 * 4 > 512 * 1024 ** 2)
    throw new UserError("本次输入张量超过 512 MiB，请减少成员、观察圈数或采样点。", 413)
}

async function planPartition(
  db: Database,
  dataDir: string,
  config: ExperimentConfig,
  split: ReturnType<typeof snapshot>,
  trial?: Trial | null,
) {
  const { train, validation, test } = split.counts
  const transfer = isTransfer(config)
  const inference = isEvaluation(config) || trial?.method === "direct"
  const role = evaluationRole(config)
  const size = split.counts[role]
  const sourceModel = transfer
    ? await resolveSource(db, dataDir, config)
    : isWeightEvaluation(config)
      ? await resolveWeight(db, dataDir, config)
      : undefined
  const limit = transfer ? (trial?.trainCount ?? Math.max(...config.target_train_sizes)) : train
  if (isEvaluation(config)) {
    const sources = isOnnx(config)
      ? modelSources(db, resolveAsset(db, config))
      : weightSources(db, config.weight_run_id)
    const collisions = overlaps(db, sources, config.split_id, "inference", role).get(config.split_id)
    if (collisions)
      throw new UserError(`有 ${collisions} 块所选电芯曾参与该模型的训练或验证，请选择独立的评估组。`, 422)
  }
  if (inference && !size)
    throw new UserError(
      `划分中没有${role === "validation" ? "验证" : "测试"}电芯。请修改 evaluation_role 或更换划分。`,
      422,
    )
  if (!inference && !isEvaluation(config)) {
    if (config.components?.earlyStop && !validation)
      throw new UserError("earlystop 需要验证组。可关闭提前停止或更换划分。", 422)
    const cycle = config.components?.scheduler
    const epochs = isFederated(config) ? config.local_epochs : config.epochs
    const sizes = transfer ? config.target_train_sizes : [train]
    if (cycle && sizes.some((size) => cycle.pctStart * (epochs * Math.ceil(size / config.batch_size)) === 1))
      throw new UserError(
        "oneCycleLRBuilder 的升温阶段只有一步，无法计算学习率。请调整 pct_start、批次或训练轮数。",
        422,
      )
  }
  if (!inference && !train) throw new UserError("训练至少需要一块训练电芯。只有验证组或测试组时，请选择模型评估。", 422)
  if (transfer && !inference && missingGroups(split.counts).length)
    throw new UserError("迁移对比实验需要训练、验证和测试电芯，请另存一份完整划分。", 422)
  verifySize(inference ? size : limit + validation + test, config)
  const rows = partitionRows(db, split.versionId, split.splitId, inference ? role : undefined)
  if (rows.length !== (inference ? size : train + validation + test))
    throw new UserError("划分与数据集成员不一致。", 409)
  const participants =
    transfer && !inference
      ? sampledRows(rows, limit, trial ? [trial.seed ?? config.seed] : transferSeeds(config))
      : rows
  const cells = participants.map((row) => inputCell(config, row))
  return { cells, sourceModel }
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
    const { cells, sourceModel } = await planPartition(db, dataDir, config, primary, trial)
    return {
      cells,
      sourceModel,
      testKey: evaluationKey(config, cells),
      datasetSignature: primary.datasetSignature,
      splitSignature: primary.splitSignature,
    }
  }
  const clients = clientSplits(config).map((id, i) => ({
    client: i + 1,
    ...(i ? snapshot(db, id, historical) : primary),
  }))
  verifySize(
    clients.reduce((n, c) => n + c.counts.train + c.counts.validation + c.counts.test, 0),
    config,
  )
  const keys = clientSplits(config)
  if (new Set(keys).size !== keys.length) throw new UserError("不同客户端需要使用不同划分。", 422)
  const conflicts = overlaps(db, keys, keys, "clients")
  const cells: InputCell[] = []
  for (const participant of clients) {
    const { client } = participant
    const shared = conflicts.get(participant.splitId)
    if (shared)
      throw new UserError(
        `客户端 C${client} 有 ${shared} 块电芯与其他客户端重复，请核对文件、内容摘要和电芯编号。`,
        422,
      )
    const part = await planPartition(db, dataDir, config, participant)
    for (const cell of part.cells) cells.push({ ...cell, client })
  }
  return {
    clients,
    cells,
    testKey: evaluationKey(config, cells),
    datasetSignature: fingerprint(clients.map((c) => c.datasetSignature)),
    splitSignature: fingerprint(clients.map((c) => c.splitSignature)),
  }
}

/** Rebuild the submitted binding using the same rules for execution and retrospective checks. */
export async function restorePlan(db: Database, dataDir: string, run: RunReport): Promise<Plan> {
  const { config, environment } = run
  const model = isOnnx(config) ? config.model_sha256 : modelVersion
  if (environment.features !== featureVersion || environment.model !== model)
    throw new UserError("当前模型或预处理版本与提交时不一致，请使用原版本。", 409)
  const plan = await planTraining(db, dataDir, config, run.trial, true)
  // A display-name edit changes neither the members nor their frozen identities.
  const identity = ({ dataset: _name, ...rest }: Participant) => rest
  if (!isDeepStrictEqual(run.clients.map(identity), (plan.clients ?? []).map(identity)))
    throw new UserError("客户端划分已变化，请核对本次输入。", 409)
  if (run.testKey !== plan.testKey) throw new UserError("本次评估范围与提交记录不符，请重新确认输入。", 409)
  return plan
}
