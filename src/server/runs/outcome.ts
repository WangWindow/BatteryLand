import type { Database } from "bun:sqlite"
import type { Dirent } from "node:fs"
import { readdir, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { parse } from "yaml"
import { metricScores, primaryMetric, resultMetrics } from "../../contracts/compute/metrics"
import { evaluationRole, type NetworkConfig, predictionRange } from "../../contracts/http/experiments"
import { type Artifact, type Estimate, type ExperimentResult, onlyPredicts, type Run } from "../../contracts/http/runs"
import { UserError } from "../errors"
import { partitionRows } from "../experiments/members"
import { readMetrics, readResult } from "./experiment"

interface Entry {
  version: string
  bytes: number
  value: Promise<unknown>
}

// Bound retained JSON by its serialized size. Hashes never retain the weight files themselves.
const maxJsonBytes = 32 * 1024 ** 2
const maxEntries = 2048
let jsonBytes = 0
const cache = new Map<string, Entry>()

function forget(key: string) {
  const entry = cache.get(key)
  if (!entry) return
  jsonBytes -= entry.bytes
  cache.delete(key)
}

/** Concurrent views share a read. A replacement, even of equal length, invalidates the result. */
async function cached<T>(kind: string, path: string, load: () => Promise<T>): Promise<T | undefined> {
  const key = `${kind}:${path}`
  const info = await stat(path).catch(() => undefined)
  if (!info?.isFile()) {
    forget(key)
    return
  }
  const version = `${info.ino}:${info.ctimeMs}:${info.mtimeMs}:${info.size}`
  const hit = cache.get(key)
  if (hit?.version === version) {
    cache.delete(key)
    cache.set(key, hit)
    return hit.value as Promise<T>
  }
  forget(key)
  const bytes = kind === "digest" ? 0 : info.size
  if (bytes > maxJsonBytes) return load()
  while (cache.size >= maxEntries || jsonBytes + bytes > maxJsonBytes) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    forget(oldest)
  }
  const value = load()
  cache.set(key, { version, bytes, value })
  jsonBytes += bytes
  try {
    return await value
  } catch (error) {
    if (cache.get(key)?.value === value) forget(key)
    throw error
  }
}

/** 最佳轮次的指标和逐电池预测，来自实验目录的 best_result.json。 */
export function outcome(dir: string) {
  return cached("result", join(dir, "best_result.json"), async () => (await readResult(dir)) ?? undefined)
}

export function history(dir: string) {
  return cached("history", join(dir, "metrics.jsonl"), () => readMetrics(dir))
}

async function scaling(path: string) {
  try {
    const label = (JSON.parse(await readFile(path, "utf8")) as { label?: { mean?: unknown; scale?: unknown } }).label
    const mean = Array.isArray(label?.mean) ? label.mean[0] : undefined
    const scale = Array.isArray(label?.scale) ? label.scale[0] : undefined
    if (typeof mean !== "number" || typeof scale !== "number" || !(scale > 0)) return undefined
    return { mean, scale }
  } catch {
    return undefined
  }
}

/** 标签缩放：训练运行写在 checkpoint/scalers.json，评估运行从它读取的 pretrain/ 里取。 */
export async function scalers(dir: string) {
  return (
    (await cached("scaling", join(dir, "checkpoint", "scalers.json"), () =>
      scaling(join(dir, "checkpoint", "scalers.json")),
    )) ??
    (await cached("scaling", join(dir, "pretrain", "scalers.json"), () =>
      scaling(join(dir, "pretrain", "scalers.json")),
    )) ??
    null
  )
}

/** 取实验启动时解析的模型参数。只有旧版运行需要重新读取归档的 YAML。 */
export async function modelSection(dir: string, config: Pick<NetworkConfig, "platform" | "model">) {
  const model = config.platform
    ? { type: config.model, params: config.platform.modelParams }
    : (parse(await readFile(join(dir, "config.yaml"), "utf8")).model as {
        type?: unknown
        params?: Record<string, unknown>
      } | null)
  const params = model?.params ?? {}
  function hasReference(value: unknown): boolean {
    if (value && typeof value === "object") return Object.values(value).some(hasReference)
    return typeof value === "string" && value.startsWith("@")
  }
  if (typeof model?.type !== "string" || hasReference(params))
    throw new UserError("运行目录的配置里没有可直接使用的模型结构。", 409)
  return { type: model.type, params }
}

/** 文件的 SHA-256；文件没有变化时复用上一次的结果。 */
export function fileDigest(path: string) {
  return cached("digest", path, async () => {
    const hash = new Bun.CryptoHasher("sha256")
    for await (const bytes of Bun.file(path).stream()) hash.update(bytes)
    return hash.digest("hex")
  })
}

/**
 * 实验目录里的全部文件，路径相对于运行目录，按路径排序。
 * 排队中的运行还没有目录；平台边运行边写文件，扫描到的条目可能在读取大小之前被替换，这两种情况都跳过。
 */
export async function files(dir: string): Promise<Artifact[]> {
  const found: Artifact[] = []
  const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT"
  async function walk(relative: string) {
    let entries: Dirent[]
    try {
      entries = await readdir(join(dir, relative), { withFileTypes: true })
    } catch (error) {
      if (missing(error)) return
      throw error
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "tmp") continue
      // Older data factories wrote regenerable feature arrays next to the checkpoint.
      if (!relative && entry.isDirectory() && entry.name === "cache") continue
      const name = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(name)
      else if (entry.isFile()) {
        try {
          found.push({ name, bytes: (await stat(join(dir, name))).size })
        } catch (error) {
          if (!missing(error)) throw error
        }
      }
    }
  }
  await walk("")
  return found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** Stage-local epochs in best_result.json must match the continuous timeline in the workbench. */
export async function checkpointEpoch(dir: string, result?: ExperimentResult) {
  if (result?.epoch === undefined) return null
  const offset = result.stage ? (await history(dir))?.findIndex((record) => record.stage === result.stage) : 0
  return result.epoch + Math.max(0, offset ?? 0)
}

export async function summarize(run: Run, dir: string): Promise<Run> {
  const result = await outcome(dir)
  if (!result) return { ...run, metrics: null, bestEpoch: null, validation: null }
  const { stage } = result
  const bestEpoch = onlyPredicts(run) ? null : await checkpointEpoch(dir, result)
  const specs = run.config.metrics
  // Historical validators scored each prefix before pooling the published estimates.
  const { min, max } = predictionRange(run.config)
  const aggregation = result.metric_aggregation ?? (min === max ? "mean_by_battery" : "per_window")
  const evaluated = result.test_predictions.filter((item) => item.target !== null).length
  const validationMetrics = metricScores(specs, result.validation ?? {})
  const monitor = primaryMetric(run.config, stage)
  return {
    ...run,
    metrics: evaluated ? resultMetrics(metricScores(specs, result.test), evaluated, aggregation) : null,
    inference: result.inference,
    bestEpoch,
    validationMetrics,
    validation: validationMetrics.find((m) => m.name === monitor?.name)?.value ?? null,
  }
}

/** EOL 来自划分冻结的整数循环数。只校正反归一化带来的千分之一圈以内误差，
 * 保留缺失值和真正不同的标签，让对比仍能拒绝不一致的电芯。 */
function actualLabel(target: number | null, frozen: number | null) {
  return target !== null && frozen !== null && Math.abs(target - frozen) <= 0.001 ? frozen : target
}

/** 平台的逐电池预测，按文件名对应到划分里的电芯。 */
export async function estimates(db: Database, run: Run, dir: string): Promise<Estimate[]> {
  const result: ExperimentResult | undefined = await outcome(dir)
  if (!result) return []
  const parts = run.clients.length
    ? run.clients
    : [{ versionId: run.config.dataset_version_id, splitId: run.config.split_id, client: undefined }]
  const cells = new Map(
    parts.flatMap(({ versionId, splitId, client }) =>
      partitionRows(db, versionId, splitId, evaluationRole(run.config)).map(
        (cell) => [cell.name, { ...cell, client }] as const,
      ),
    ),
  )
  return result.test_predictions.flatMap((item) => {
    const cell = cells.get(item.file_name)
    return cell
      ? [
          {
            id: cell.id,
            client: cell.client,
            estimate: item.prediction,
            lower: null,
            upper: null,
            sourceId: cell.sourceId,
            digest: cell.digest,
            name: cell.name,
            group: cell.group,
            actual: actualLabel(item.target, cell.eol),
          },
        ]
      : []
  })
}
