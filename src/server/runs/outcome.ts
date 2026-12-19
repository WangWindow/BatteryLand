import type { Database } from "bun:sqlite"
import type { Dirent } from "node:fs"
import { readdir, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { parse } from "yaml"
import type { MetricSpec } from "../../contracts/http/experiments"
import {
  type Artifact,
  type Estimate,
  type ExperimentResult,
  type Metrics,
  type MetricValues,
  onlyPredicts,
  type Run,
} from "../../contracts/http/runs"
import { UserError } from "../errors"
import { partitionRows } from "../experiments/members"
import { readMetrics, readResult } from "./experiment"

interface Entry {
  key: string
  value: unknown
}
const cache = new Map<string, Entry>()

/** 文件的版本：修改时间和大小。实验每写一次，版本都会变。 */
async function version(path: string) {
  try {
    const info = await stat(path)
    return info.isFile() ? `${info.mtimeMs}:${info.size}` : undefined
  } catch {
    return undefined
  }
}

/** 同一个文件可以按不同的方式读取（解析后的内容或摘要），缓存按用途分开。 */
async function cached<T>(kind: string, path: string, load: () => Promise<T>): Promise<T | undefined> {
  const key = await version(path)
  if (key === undefined) return undefined
  const entry = `${kind}:${path}`
  const hit = cache.get(entry)
  if (hit?.key === key) return hit.value as T
  const value = await load()
  cache.set(entry, { key, value })
  return value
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

/** 实验绑定的配置里的模型：类型和参数。参数引用了变量时不能脱离配置使用。 */
export async function modelSection(dir: string) {
  const model = parse(await readFile(join(dir, "config.yaml"), "utf8")).model as {
    type?: unknown
    params?: Record<string, unknown>
  } | null
  const params = model?.params ?? {}
  if (
    typeof model?.type !== "string" ||
    Object.values(params).some((value) => typeof value === "string" && value.startsWith("@"))
  )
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

/** 平台的 mape 是 0 到 1 的比例，工作台按百分数展示；准确率已经是百分数。 */
const percent = (name: string, value: number) => (name === "mape" ? value * 100 : value)

/** 展示的指标取自平台：YAML 里声明的 metric 组件各有 best_result.json 中的一项。 */
function summary(test: MetricValues, specs: MetricSpec[] | undefined, evaluated: number): Metrics | null {
  if (!evaluated) return null
  const value = (name: string) => {
    if (typeof test[name] !== "number") throw new UserError(`平台没有输出 ${name} 指标，请检查运行目录。`, 409)
    return test[name] as number
  }
  return {
    evaluated,
    mae: value("mae"),
    rmse: value("rmse"),
    mape: percent("mape", value("mape")),
    requested: specs?.map(({ name, type }) => ({
      name,
      value: percent(name, value(name)),
      percent: type === "mape" || type === "accuracy",
    })),
    coverage: null,
    meanWidth: null,
  }
}

/** 运行的汇总信息：指标、最佳轮次和该轮的验证误差，都取自实验目录。 */
export async function summarize(run: Run, dir: string): Promise<Run> {
  const result = await outcome(dir)
  if (!result) return { ...run, metrics: null, bestEpoch: null, validation: null }
  let bestEpoch: number | null = null
  if (!onlyPredicts(run) && run.counts.validation > 0 && result.epoch !== undefined) {
    // 分阶段微调的每个阶段从第 1 轮重新计数，运行记录使用连续的轮次
    const { epoch, stage } = result
    const earlier = ((await history(dir)) ?? []).filter(
      (record) => record.stage !== undefined && record.stage !== stage,
    )
    bestEpoch = earlier.length + epoch
  }
  return {
    ...run,
    metrics: summary(
      result.test,
      run.config.metrics,
      result.test_predictions.filter((item) => item.target !== null).length,
    ),
    bestEpoch,
    validation: bestEpoch === null ? null : (result.validation?.mae ?? null),
  }
}

/** 平台的逐电池预测，按文件名对应到划分里的电芯。 */
export async function estimates(db: Database, run: Run, dir: string): Promise<Estimate[]> {
  const result: ExperimentResult | undefined = await outcome(dir)
  if (!result) return []
  const cells = new Map(
    partitionRows(db, run.config.dataset_version_id, run.config.split_id).map((cell) => [cell.name, cell]),
  )
  return result.test_predictions.flatMap((item) => {
    const cell = cells.get(item.file_name)
    return cell
      ? [
          {
            id: cell.id,
            estimate: item.prediction,
            lower: null,
            upper: null,
            sourceId: cell.sourceId,
            digest: cell.digest,
            name: cell.name,
            group: cell.group,
            actual: item.target,
          },
        ]
      : []
  })
}
