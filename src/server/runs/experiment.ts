import { open, readFile } from "node:fs/promises"
import { join } from "node:path"
import { clientLimit } from "../../contracts/http/federation"
import type { EpochRecord, ExperimentResult, ExperimentStatus, LogChunk, MetricValues } from "../../contracts/http/runs"
import { UserError } from "../errors"

/** Python can emit non-finite numbers. Preserve quoted text, including user-defined metric names. */
export function parsePlatformJson(text: string) {
  try {
    return JSON.parse(text)
  } catch {
    return JSON.parse(
      text.replace(/"(?:[^"\\]|\\.)*"|-?Infinity|\bNaN\b/g, (token) => (token.startsWith('"') ? token : "null")),
    )
  }
}

const chunk = 256 * 1024

/** 实验运行期间文件可能尚未写出；平台通过临时文件替换写出状态和结果，读到的一定是完整内容。 */
async function json(dir: string, name: string): Promise<unknown> {
  try {
    return parsePlatformJson(await readFile(join(dir, name), "utf8"))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw new UserError(`实验目录中的 ${name} 无法读取。`, 409)
  }
}

function metrics(value: unknown, at: string): MetricValues {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new UserError(`实验目录中的 ${at} 不是指标映射。`, 409)
  const result: MetricValues = Object.create(null)
  for (const [key, item] of Object.entries(value)) {
    if (item !== null && (typeof item !== "number" || !Number.isFinite(item)))
      throw new UserError(`实验目录中的 ${at}.${key} 不是数值。`, 409)
    result[key] = item
  }
  return result
}

function required(value: unknown, at: string): string {
  if (typeof value !== "string") throw new UserError(`实验目录中的 ${at} 缺少。`, 409)
  return value
}

function clientMetrics(clients: EpochRecord["clients"]) {
  if (!Array.isArray(clients) || clients.length > clientLimit) throw new UserError("联邦客户端记录无效。", 409)
  return clients.map((item, index) => {
    if (!item || item.client !== index + 1) throw new UserError("联邦客户端编号无效。", 409)
    return {
      client: item.client,
      train: metrics(item.train, "clients.train"),
      validation: metrics(item.validation, "clients.validation"),
      test: metrics(item.test, "clients.test"),
    }
  })
}

const states = ["running", "completed", "failed", "interrupted"]

export async function readStatus(dir: string): Promise<ExperimentStatus | null> {
  const value = (await json(dir, "status.json")) as Partial<ExperimentStatus> | undefined
  if (value === undefined) return null
  if (!value || !states.includes(value.status ?? "") || typeof value.started_at !== "string")
    throw new UserError("实验目录中的 status.json 无法识别。", 409)
  return value as ExperimentStatus
}

/** metrics.jsonl 每轮追加一行。末尾尚未写完的行留到下次读取。 */
export async function readMetrics(dir: string): Promise<EpochRecord[]> {
  let content: string
  try {
    content = await readFile(join(dir, "metrics.jsonl"), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw new UserError("实验目录中的 metrics.jsonl 无法读取。", 409)
  }
  const lines = content.split("\n")
  // 最后一段之后没有换行，这一行可能只写了一半
  lines.pop()
  const records: EpochRecord[] = []
  for (const [index, source] of lines.entries()) {
    if (!source) continue
    let value: Partial<EpochRecord>
    try {
      value = parsePlatformJson(source)
    } catch {
      throw new UserError(`实验目录中的 metrics.jsonl 第 ${index + 1} 行无法解析。`, 409)
    }
    if (!Number.isInteger(value.epoch) || (value.epoch as number) < 1)
      throw new UserError(`实验目录中的 metrics.jsonl 第 ${index + 1} 行缺少轮次。`, 409)
    records.push({
      ...(value.clients === undefined ? {} : { clients: clientMetrics(value.clients) }),
      ...(value.stage === undefined ? {} : { stage: required(value.stage, "stage") }),
      epoch: value.epoch as number,
      train: metrics(value.train, "train"),
      validation: metrics(value.validation, "validation"),
      test: metrics(value.test, "test"),
    })
  }
  return records
}

export async function readResult(dir: string): Promise<ExperimentResult | null> {
  const value = (await json(dir, "best_result.json")) as Partial<ExperimentResult> | null | undefined
  if (value === undefined) return null
  const { test_predictions } = value ?? {}
  if (
    value?.test_predictions_aggregation !== "mean_by_battery" ||
    (value.metric_aggregation != null &&
      value.metric_aggregation !== "per_window" &&
      value.metric_aggregation !== "mean_by_battery") ||
    !Array.isArray(test_predictions) ||
    test_predictions.some(
      (item) =>
        !item ||
        typeof item.file_name !== "string" ||
        typeof item.prediction !== "number" ||
        !Number.isFinite(item.prediction) ||
        (item.target !== null && (typeof item.target !== "number" || !Number.isFinite(item.target))),
    )
  )
    throw new UserError("实验目录中的 best_result.json 无法识别。", 409)
  const result: ExperimentResult = {
    test: metrics(value.test, "test"),
    metric_aggregation: value.metric_aggregation,
    test_predictions_aggregation: "mean_by_battery",
    test_predictions,
  }
  const timing = value.inference
  if (timing !== undefined) {
    if (
      !timing ||
      !Number.isSafeInteger(timing.samples) ||
      timing.samples < 1 ||
      !Number.isSafeInteger(timing.warmup) ||
      timing.warmup < 0 ||
      !Number.isFinite(timing.medianMs) ||
      timing.medianMs < 0 ||
      !Number.isFinite(timing.p95Ms) ||
      timing.p95Ms < timing.medianMs
    )
      throw new UserError("实验目录中的推理耗时记录无效。", 409)
    result.inference = timing
  }
  if (value.epoch !== undefined) result.epoch = value.epoch
  if (value.stage !== undefined) result.stage = required(value.stage, "stage")
  if (value.train !== undefined) result.train = metrics(value.train, "train")
  if (value.validation !== undefined) result.validation = metrics(value.validation, "validation")
  return result
}

/** 块尾的多字节字符可能只写了一半，游标退到它之前。 */
function complete(buffer: Buffer, length: number) {
  const last = buffer[length - 1]
  if (last === undefined || last < 0x80) return length
  let start = length
  while (start > 0 && ((buffer[start - 1] ?? 0) & 0xc0) === 0x80) start--
  // 末尾是单独的首字节，后面的续字节尚未写出
  if (start === length) return length - 1
  const lead = buffer[start - 1] ?? 0
  const expected = lead >= 0xf0 ? 3 : lead >= 0xe0 ? 2 : lead >= 0xc0 ? 1 : 0
  return length - start === expected ? length : expected ? start - 1 : start
}

/** 从字节游标处读取日志的新增内容，单次最多一个块。 */
export async function readLog(dir: string, cursor: number, name = "train.log"): Promise<LogChunk> {
  const path = join(dir, name)
  let file: Awaited<ReturnType<typeof open>>
  try {
    file = await open(path, "r")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { text: "", cursor: 0, size: 0 }
    throw error
  }
  try {
    const { size } = await file.stat()
    const start = Math.min(Math.max(0, Math.floor(cursor)), size)
    const end = Math.min(size, start + chunk)
    if (end === start) return { text: "", cursor: start, size }
    const buffer = Buffer.alloc(end - start)
    let read = 0
    while (read < buffer.length) {
      const { bytesRead } = await file.read(buffer, read, buffer.length - read, start + read)
      if (!bytesRead) break
      read += bytesRead
    }
    const used = complete(buffer, read)
    return { text: buffer.subarray(0, used).toString("utf8"), cursor: start + used, size }
  } finally {
    await file.close()
  }
}
