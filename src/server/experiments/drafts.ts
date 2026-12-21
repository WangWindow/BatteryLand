import type { Database } from "bun:sqlite"
import { parseConfig } from "../../contracts/compute/config"
import { isFederated } from "../../contracts/compute/federation"
import { parseReference, translateReferences } from "../../contracts/compute/references"
import { lastCycleBeforeEol, observationLimit } from "../../contracts/compute/training"
import { isTransfer, transferFields, transferRunCount, transferSeeds } from "../../contracts/compute/transfer"
import { extensionDigests, samePins } from "../../contracts/http/components"
import { includedRoles } from "../../contracts/http/datasets"
import {
  type ArchiveExperiment,
  type Experiment,
  type ExperimentConfig,
  isOnnx,
  isWeightEvaluation,
  modelLabel,
  numberFields,
  type Partition,
  type SampleSummary,
  type SaveExperiment,
  type ValidationSummary,
} from "../../contracts/http/experiments"
import { clientLimit } from "../../contracts/http/federation"
import { controlMethods } from "../../contracts/http/transfer"
import { registry } from "../components/catalog"
import { bindingLookup } from "../data/binding"
import { cycleNumberLimit, memberState } from "../data/datasets"
import { UserError } from "../errors"
import { resolveWeight, trainedModels } from "../models/checkpoints"
import { bindGraph, resolveGraph } from "../models/evaluation"
import { binding, bindingColumns, bindingJoin, type CountsRow } from "../runs/rows"
import { indexComponents, indexInputs } from "./inputs"
import { overlaps, weightSources } from "./lineage"
import { partitionRows, sampledRows, snapshot, usable } from "./members"
import { planTraining } from "./plan"
import { references } from "./references"
import { resolveSource } from "./transfer"

export async function validated(
  db: Database,
  dataDir: string,
  text: string,
  experimentName?: string,
): Promise<ExperimentConfig> {
  // 划分在配置里以固定名称出现，数据集改名不影响已有草稿。
  const lookup = bindingLookup(db)
  const { config, problems, name } = parseConfig(text, (binding) => lookup.get(binding) ?? undefined, registry(db))
  const problem = problems[0]
  if (problem) throw new UserError(`第 ${problem.line} 行 · ${problem.message}`, 422)
  if (!config) throw new UserError("请检查实验配置。", 422)
  if (name !== undefined && experimentName !== undefined && name !== experimentName)
    throw new UserError("mate.experiment 与提交的实验名称不一致。", 422)
  return bindReference(db, dataDir, config)
}

/** 配置只记录已有权重的位置。摘要按持久目录里的记录补全，执行前仍会重新核对。 */
async function bindReference(db: Database, dataDir: string, config: ExperimentConfig): Promise<ExperimentConfig> {
  if (isOnnx(config)) return bindGraph(db, config)
  const { pretrain_path, ...rest } = config
  if (!pretrain_path) return rest as ExperimentConfig
  const reference = parseReference(pretrain_path)
  const model = reference && (await trainedModels(db, dataDir, reference.id))[0]
  const weight =
    reference && model && reference.imported === !!model.imported
      ? model.weights.find((item) => item.name === reference.file)
      : undefined
  if (!weight) throw new UserError("没有找到配置引用的权重，请从模型库重新选择。", 422)
  return (
    isWeightEvaluation(rest as ExperimentConfig)
      ? { ...rest, model_sha256: weight.digest }
      : { ...rest, source_sha256: weight.digest }
  ) as ExperimentConfig
}

// 旧记录可能先保存了对照，甚至仅保留对照。优先打开微调，保留历史结果的入口。
const control = `coalesce(json_extract(trial,'$.method') IN ('${controlMethods.join("','")}'),0)`
const select = `SELECT x.id, x.name, x.revision, max(x.updated_at,coalesce(r.created_at,0)) AS updatedAt,
  coalesce((SELECT recorded_at FROM experiment_revisions WHERE experiment_id=x.id ORDER BY revision LIMIT 1),x.updated_at) AS createdAt,
  x.model, x.yaml, x.archived, i.task_type AS taskType, i.removed_input AS removedInput,
  (SELECT json_group_array(id) FROM split_versions WHERE removed=1 AND id IN
    (SELECT x.split_id UNION ALL SELECT value FROM json_each(i.clients))) AS removedSplits,
  s.id AS splitId,s.name AS splitName,v.id AS versionId,i.kind,i.component_pins AS componentPins,
  (SELECT count(*) FROM runs WHERE experiment_id=x.id AND NOT ${control}) AS runs,
  (SELECT count(*) FROM runs WHERE experiment_id=x.id AND NOT ${control} AND state='succeeded') AS completed,
  (SELECT count(*) FROM runs WHERE experiment_id=x.id AND NOT ${control} AND finished_at IS NULL) AS running,
  (SELECT count(*) FROM runs WHERE experiment_id=x.id AND ${control}) AS controls,
  (SELECT count(*) FROM runs WHERE experiment_id=x.id AND ${control} AND finished_at IS NULL) AS controlsRunning,
  CASE WHEN i.kind='transfer' THEN r.config END AS transferConfig,
  r.id AS runId,
  r.created_at AS submittedAt,r.state,r.epoch,r.planned_epochs AS epochs,
  ${bindingColumns} FROM experiments x ${bindingJoin}
  JOIN experiment_inputs i ON i.experiment_id=x.id
  LEFT JOIN runs r ON r.number=(SELECT number FROM runs WHERE experiment_id=x.id
    ORDER BY ${control},(finished_at IS NULL) DESC, (state='queued'), (state='failed') DESC,
      (state='interrupted') DESC, (state='cancelled') DESC, number LIMIT 1)`
type Row = Omit<Experiment, "archived" | "counts" | "planned" | "removedSplits"> & {
  archived: number
  removedSplits: string
  transferConfig: string | null
} & CountsRow
function draft({ transferConfig, removedSplits, ...row }: Row): Experiment {
  const config: ExperimentConfig | undefined = transferConfig ? JSON.parse(transferConfig) : undefined
  const planned = isTransfer(config) && config.transfer_strategies ? transferRunCount(config) : row.runs
  return { ...binding(row), planned, archived: !!row.archived, removedSplits: JSON.parse(removedSplits) }
}

/** Only return the fields needed to select and preflight an experiment. */
export function partitions(
  db: Database,
  scope: {
    source?: string
    peers?: string
    role?: string
    weights?: string
    cutoff?: number
  } = {},
): Partition[] {
  const { source: sourceRun, peers, role: group, weights, cutoff = 0 } = scope
  const selected = peers?.split(",") ?? []
  if (selected.length > clientLimit || selected.some((id) => !/^[a-f0-9-]{36}$/.test(id)))
    throw new UserError("请提供有效的客户端划分。")
  if (group !== undefined && group !== "validation" && group !== "test") throw new UserError("请选择验证组或测试组。")
  const evaluation = !!weights
  const role = group === "validation" ? "validation" : "test"
  const known = weights
    ? overlaps(db, weightSources(db, weights), undefined, "inference", role)
    : sourceRun
      ? overlaps(db, weightSources(db, sourceRun), undefined, "transfer")
      : selected.length
        ? overlaps(db, selected, undefined, "clients")
        : null
  // Keep the independence check above on the original split, even for a smaller window or sample.
  const used = `${evaluation ? `a.role='${role}'` : "a.role<>'excluded'"} AND (m.cycles IS NULL OR m.cycles>?1)`
  const skippedTraining = "a.role='train' AND m.cycles<=?1"
  type Summary = Omit<Partition, "counts" | "skipped" | "skippedTrainingWindow"> &
    CountsRow & {
      skippedEol: number | null
      skippedRecords: number | null
      skippedRawLimit: number | null
      skippedTrain: number
      skippedValidation: number
      skippedTest: number
    }
  return db
    .query<
      Summary,
      [number]
    >(`SELECT s.id,s.version_id AS versionId,s.version AS split,s.name AS splitName,s.binding AS binding,
    d.name AS dataset,v.version,
    sum(a.role='train') AS train,sum(a.role='validation') AS validationCount,
    sum(a.role='test') AS test,sum(a.role='excluded') AS excluded,
    count(*) FILTER (WHERE ${skippedTraining}) AS skippedTrain,
    min(m.cycles) FILTER (WHERE ${skippedTraining}) AS skippedEol,
    min(json_extract(p.quality,'$.cycles')) FILTER (WHERE ${skippedTraining}) AS skippedRecords,
    min(${cycleNumberLimit}) FILTER (WHERE ${skippedTraining}) AS skippedRawLimit,
    count(*) FILTER (WHERE a.role='validation' AND m.cycles<=?1) AS skippedValidation,
    count(*) FILTER (WHERE a.role='test' AND m.cycles<=?1) AS skippedTest,
    sum(a.role='${role}' AND m.cycles IS NULL) AS unlabelled,
    min(m.cycles) FILTER (WHERE ${used}) AS minEol,
    min(json_extract(p.quality,'$.cycles')) FILTER (WHERE ${used}) AS minRecords,
    min(${cycleNumberLimit}) FILTER (WHERE ${used}) AS rawLimit,
    sum(${used} AND ((${memberState})<>'current' OR coalesce(p.nominal_ah,0)<=0)) AS invalid
    FROM split_versions s JOIN split_members a ON a.split_id=s.id
    JOIN dataset_versions v ON v.id=s.version_id JOIN datasets d ON d.id=v.dataset_id
    JOIN dataset_members m ON m.version_id=v.id AND m.file_id=a.file_id JOIN cell_profiles p ON p.digest=m.digest
    LEFT JOIN files f ON f.source_id=m.source_id AND f.group_name=m.group_name AND f.name=m.name
    LEFT JOIN file_reviews r ON r.file_id=f.id WHERE s.removed=0 GROUP BY s.id ORDER BY s.created_at DESC`)
    .all(cutoff)
    .map(({ skippedTrain, skippedValidation, skippedTest, skippedEol, skippedRecords, skippedRawLimit, ...row }) => {
      const part = binding(row)
      const skipped = { train: skippedTrain, validation: skippedValidation, test: skippedTest }
      for (const group of includedRoles) {
        part.counts[group] -= skipped[group]
        part.counts.excluded += skipped[group]
      }
      const skippedTrainingWindow =
        skippedTrain && !part.counts.train && !evaluation
          ? observationLimit(skippedRecords, skippedEol, skippedRawLimit)
          : undefined
      return { ...part, skipped, skippedTrainingWindow, overlap: known?.get(row.id) }
    })
}

/** Preview the same union of target inputs as a transfer submission, without reading PKLs. */
export function sampleSummary(db: Database, split: string, size: number, seed: number, repeats: number, cutoff = 0) {
  if (
    !Number.isInteger(size) ||
    size < transferFields.target_train_sizes.items.minimum ||
    size > transferFields.target_train_sizes.items.maximum ||
    !Number.isInteger(repeats) ||
    repeats < transferFields.seed_repeats.minimum ||
    repeats > transferFields.seed_repeats.maximum ||
    !Number.isInteger(seed) ||
    seed < numberFields.seed.min ||
    seed + repeats - 1 > numberFields.seed.max
  )
    throw new UserError("请核对目标样本量、起始种子与重复数。")
  const part = snapshot(db, split)
  if (!part.counts.validation || !part.counts.test || size > part.counts.train)
    throw new UserError("请使用完整训练划分，并核对可用样本量。", 422)
  const rows = partitionRows(db, part.versionId, split)
  if (rows.length !== part.counts.train + part.counts.test + part.counts.validation)
    throw new UserError("划分与数据集成员不一致。", 409)
  const participants = sampledRows(
    rows.filter((row) => usable(row, cutoff)),
    size,
    transferSeeds({ seed, seed_repeats: repeats }),
  )
  const result: SampleSummary = { training: 0, minEol: null, minRecords: null, rawLimit: null, invalid: 0 }
  const min = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b))
  for (const row of participants) {
    if (row.role === "train") result.training++
    if (row.state !== "current" || !row.nominalAh || row.nominalAh <= 0) result.invalid++
    result.minEol = min(result.minEol, row.eol)
    result.minRecords = min(result.minRecords, row.records)
    result.rawLimit = min(result.rawLimit, row.rawLimit)
  }
  return result
}

export function listExperiments(db: Database) {
  return db.query<Row, []>(`${select} ORDER BY createdAt,x.rowid`).all().map(draft)
}

export function getExperiment(db: Database, id: string, revision?: number) {
  const row = db.query<Row, [string]>(`${select} WHERE x.id=?`).get(id)
  if (!row) throw new UserError("未找到该实验。", 404)
  if (revision !== undefined && row.revision !== revision)
    throw new UserError("实验已被修改。请先保留当前配置，再载入最新修订或另存为新实验。", 409)
  return draft(row)
}

export function editableExperiment(db: Database, id: string, revision?: number) {
  const current = getExperiment(db, id, revision)
  if (current.runId) throw new UserError("这个实验已经提交。要调整配置或再次运行，请用此配置新建实验。", 409)
  if (current.archived) throw new UserError("请先还原归档的实验。", 409)
  return current
}

async function checkedDraft(db: Database, dataDir: string, input: SaveExperiment) {
  const name = input.name.trim()
  if (!name || /\p{Cc}/u.test(name)) throw new UserError("请填写有效的实验名称。")
  const names = new Map(references(db).map((r) => [r.label, r.key]))
  const yaml = translateReferences(input.yaml, names)
  const config = await validated(db, dataDir, yaml, name)
  const pins = extensionDigests(config.extensions)
  if (!samePins(input.componentPins ?? "{}", pins))
    throw new UserError("组件源码已更新，请刷新组件库并核对新版本后保存。", 409)
  return { name, config, pins, yaml }
}

/** Run the same input and lineage checks as submission without persisting or executing a draft. */
export async function validateExperiment(
  db: Database,
  dataDir: string,
  input: SaveExperiment,
): Promise<ValidationSummary> {
  const { config } = await checkedDraft(db, dataDir, input)
  const plan = await planTraining(db, dataDir, config)
  const counts = { train: 0, validation: 0, test: 0 }
  let unlabelled = 0
  let short = 0
  for (const { role, eol, records } of plan.cells) {
    counts[role]++
    if (eol === null) unlabelled++
    // 记录少于观察窗口的电芯由平台补零
    if ((records ?? 0) < config.early_cycles) short++
  }
  return {
    modelLabel: modelLabel(config),
    counts,
    unlabelled,
    short,
    skipped: plan.skipped.length,
    skippedExamples: plan.skipped
      .slice(0, 5)
      .map(
        (cell) =>
          `${cell.name}（EOL ${cell.eol} 圈，${{ train: "训练", validation: "验证", test: "测试" }[cell.role] ?? cell.role}）`,
      ),
    // 把观察窗口缩短到这个值以内，被排除的电芯就都能参与
    skippedWindow: plan.skipped.length
      ? lastCycleBeforeEol(plan.skipped.reduce((limit, cell) => Math.min(limit, cell.eol), Infinity))
      : null,
    signature: plan.testKey,
    clients: plan.clients?.length ?? 0,
    runs: isTransfer(config) ? transferRunCount(config) : 1,
  }
}

export async function saveExperiment(db: Database, dataDir: string, input: SaveExperiment, existing?: string) {
  if ((existing !== undefined) !== (input.revision !== undefined)) throw new UserError("更新实验时请提供当前修订号。")
  if (existing) editableExperiment(db, existing, input.revision)
  const { name, config, pins, yaml } = await checkedDraft(db, dataDir, input)
  if (isWeightEvaluation(config)) await resolveWeight(db, dataDir, config)
  if (isOnnx(config)) await resolveGraph(db, dataDir, config)
  if (isTransfer(config)) await resolveSource(db, dataDir, config)
  if (isFederated(config)) await planTraining(db, dataDir, config)
  const id = existing ?? crypto.randomUUID()
  return db.transaction(() => {
    if (
      !db
        .query("SELECT 1 FROM split_versions WHERE version_id=? AND id=? AND removed=0")
        .get(config.dataset_version_id, config.split_id)
    )
      throw new UserError("找不到对应的数据版本和划分，请重新选择。", 422)
    const values = [name, Date.now(), config.split_id, yaml, config.model, id]
    if (existing) {
      const current = editableExperiment(db, id, input.revision)
      if (current.yaml === yaml && current.name === name && samePins(current.componentPins, pins)) return current
      db.run(
        "UPDATE experiments SET revision=revision+1, name=?, updated_at=?, split_id=?, yaml=?, model=? WHERE id=?",
        values,
      )
    } else {
      db.run(
        "INSERT INTO experiments(name, updated_at, split_id, yaml, model, id, revision) VALUES(?,?,?,?,?,?,1)",
        values,
      )
    }
    indexInputs(db, id, config)
    indexComponents(db, id, yaml)
    return getExperiment(db, id)
  })()
}

export function archiveExperiment(db: Database, id: string, { archived, revision }: ArchiveExperiment) {
  return db.transaction(() => {
    const current = getExperiment(db, id, revision)
    if (current.archived === archived) return current
    if (archived && db.query("SELECT 1 FROM runs WHERE experiment_id=? AND finished_at IS NULL").get(id))
      throw new UserError("实验仍有排队或执行中的任务，结束后可归档。", 409)
    db.run("UPDATE experiments SET archived=?,updated_at=?,revision=revision+1 WHERE id=?", [
      Number(archived),
      Date.now(),
      id,
    ])
    return getExperiment(db, id)
  })()
}
