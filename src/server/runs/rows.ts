import { parseConfig } from "../../contracts/compute/config"
import { clientCounts } from "../../contracts/compute/federation"
import { bindingKey, extensionDigests } from "../../contracts/http/components"
import type { RoleCounts } from "../../contracts/http/datasets"
import { evaluationRole, isEvaluation } from "../../contracts/http/experiments"
import type { Run, RunState } from "../../contracts/http/runs"
import type { Trial } from "../../contracts/http/transfer"

// The same immutable partition summary is used for drafts and runs.
export const bindingColumns = `coalesce(d.original_name,d.name) AS dataset, v.version, s.version AS split, b.train, b.validation AS validationCount, b.test, b.excluded`
export const bindingJoin = `JOIN split_versions s ON s.id=x.split_id
  JOIN dataset_versions v ON v.id=s.version_id JOIN datasets d ON d.id=v.dataset_id
  JOIN split_counts b ON b.split_id=s.id`
export type CountsRow = Omit<RoleCounts, "validation"> & { validationCount: number }
export function binding<T extends CountsRow>({ train, validationCount, test, excluded, ...row }: T) {
  return { ...row, counts: { train, validation: validationCount, test, excluded } }
}

/** 运行在数据库里的一行：标识、所属实验、划分、队列状态和轮次进度。 */
/** 各组里 EOL 超过观察窗口的电芯数：平台会跳过其余的，它们不参与这次运行。 */
const usable = (role: string) =>
  `(SELECT count(*) FROM split_members a JOIN dataset_members m ON m.version_id=v.id AND m.file_id=a.file_id
    WHERE a.split_id=s.id AND a.role='${role}' AND (m.cycles IS NULL OR m.cycles>json_extract(x.config,'$.early_cycles')))`

export type Row = Omit<Run, "clients" | "trial" | "counts" | "config" | "metrics" | "bestEpoch" | "validation"> &
  CountsRow & {
    usableTrain: number
    usableValidation: number
    usableTest: number
    clients: string | null
    config: string
    trial: string | null
    yaml: string
    environment: string
    sourceId: string
    state: RunState
  }
export const runSelect = `SELECT x.id,x.number,x.experiment_id AS experimentId,x.name,x.revision,x.config,x.state,x.trial,x.clients,
  e.name AS experimentName,
  x.yaml,x.environment,x.epoch,x.created_at AS createdAt,x.started_at AS startedAt,x.finished_at AS finishedAt,
  x.message,x.test_key AS testKey,v.source_id AS sourceId,s.name AS splitName,${bindingColumns},
  ${usable("train")} AS usableTrain,${usable("validation")} AS usableValidation,${usable("test")} AS usableTest
  FROM runs x JOIN experiments e ON e.id=x.experiment_id ${bindingJoin}`

// Earlier snapshots saved declared component names. Recover the selected aliases
// and monitor direction from that run's YAML without rewriting the saved trial.
const projections = new Map<string, Run["config"] | undefined>()
function restoreConfig(row: Pick<Row, "config" | "yaml">) {
  const config = JSON.parse(row.config) as Run["config"]
  if (!config.metrics?.some((m) => m.component === undefined) || !row.yaml) return config
  if (!projections.has(row.yaml)) {
    const oldest = projections.keys().next().value
    if (projections.size >= 128 && oldest !== undefined) projections.delete(oldest)
    projections.set(row.yaml, parseConfig(row.yaml).config)
  }
  const projected = projections.get(row.yaml)
  if (projected?.metrics) config.metrics = projected.metrics
  if (projected && "components" in projected && "components" in config && config.components) {
    for (const stage of ["earlyStop", "earlyStopLP"] as const) {
      const next = projected.components?.[stage]
      const old = config.components[stage]
      if (old && next && next.monitor === old.monitor)
        config.components[stage] = { ...old, whichIsBetter: next.whichIsBetter, enabled: next.enabled }
    }
  }
  return config
}

export function runConfig(row: Pick<Row, "config" | "yaml">) {
  const config = restoreConfig(row)
  if (config.extensions && config.metrics) {
    const pins = extensionDigests(config.extensions)
    config.metrics = config.metrics.map((metric) => {
      const sourceDigest = pins[bindingKey("metric", metric.type)]
      return sourceDigest ? { ...metric, sourceDigest } : metric
    })
  }
  return config
}

/** 数据库里没有指标和最佳轮次：它们在实验目录里，由 outcome.ts 读取后补上。 */
export function decodeRun(row: Row): Run {
  const result = binding(row)
  const clients: Run["clients"] = row.clients ? JSON.parse(row.clients) : []
  if (clients.length) result.counts = clientCounts(clients)
  const trial: Trial | null = row.trial ? JSON.parse(row.trial) : null
  const config = runConfig(row)
  const targetPool = trial ? row.usableTrain : undefined
  // EOL 不超过观察窗口的电芯不参与：计入排除，其余按实际参与的数量显示
  if (!clients.length)
    for (const [role, usable] of [
      ["train", row.usableTrain],
      ["validation", row.usableValidation],
      ["test", row.usableTest],
    ] as const) {
      result.counts.excluded += result.counts[role] - usable
      result.counts[role] = usable
    }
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
  return { ...result, targetPool, clients, trial, config, metrics: null, bestEpoch: null, validation: null }
}
