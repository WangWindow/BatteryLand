import Ajv from "ajv"
import { type IncrementalData, incrementalSchema } from "../../contracts/compute/incremental"
import { channels, type WindowData, windowSchema } from "../../contracts/compute/signals"
import type { IncrementalQuery } from "../../contracts/http/incremental"
import type { WindowQuery } from "../../contracts/http/signals"
import { InvalidCacheError, UserError } from "../errors"
import type { ComputeEnvironment } from "./environments"

const ajv = new Ajv()
const validWindow = ajv.compile<WindowData>(windowSchema)
const validIncremental = ajv.compile<IncrementalData>(incrementalSchema)
type IncrementalRequest = IncrementalQuery & { points: number; threshold: number }
type Query = WindowQuery | IncrementalRequest

function checkIncremental(line: string, query: IncrementalRequest) {
  const data: unknown = JSON.parse(line)
  if (!validIncremental(data)) throw new Error("Invalid incremental capacity")
  if ("reason" in data) return data
  const sign = query.phase === "charge" ? 1 : -1
  const binned = query.method === "binned"
  if (
    data.start >= data.end ||
    data.end >= query.points ||
    data.available > query.points ||
    (binned
      ? data.end - data.start < 29 || data.intervals.length < 20 || Math.abs(data.currentA) < 1e-9
      : sign * data.currentA < query.threshold)
  )
    throw new Error("Invalid segment")
  for (const [i, p] of data.intervals.entries()) {
    const prior = data.intervals[i - 1]
    if (
      p.first < data.start ||
      p.last > data.end ||
      p.last <= p.first ||
      sign * p.deltaV + 1e-10 < query.stepMV / 1000 ||
      (binned && (p.slope < 0 || Math.abs(p.deltaV) !== 0.005)) ||
      (prior &&
        (binned
          ? Math.abs(p.midpointV - prior.midpointV - 0.005) > 1e-8
          : prior.midpointV >= p.midpointV || (sign > 0 ? prior.last !== p.first : prior.first !== p.last)))
    )
      throw new Error("Invalid interval")
  }
  return data
}

function checkWindow(output: string, { start, end, budget }: WindowQuery) {
  const data: unknown = JSON.parse(output)
  if (!validWindow(data)) throw new Error("Invalid window response")
  const samples = data.samples
  if (
    samples.length !== Math.min(budget, end - start) ||
    samples[0] !== start ||
    samples.at(-1) !== end - 1 ||
    samples.some((value, i) => i > 0 && value <= (samples[i - 1] ?? -1)) ||
    channels.some(
      (key) => data.values[key].length !== samples.length || data.breaks[key].some((i) => i >= samples.length),
    )
  ) {
    throw new Error("Misaligned samples")
  }
  return data
}

function startWorker(env: ComputeEnvironment, cwd: string, mode: "windows" | "inspect-stream") {
  const child = Bun.spawn({ ...env.command(mode, String(process.pid)), cwd, stdin: "pipe" })
  return { process: child, output: child.stdout.getReader(), uses: 0 }
}

type Worker = ReturnType<typeof startWorker>

/** Exchange one message at a time. A broken pipe or a partial line retires the worker. */
async function responseLine(worker: Worker, limit: number, failure: (code: number) => Error) {
  const decoder = new TextDecoder()
  let line = ""
  while (!line.endsWith("\n")) {
    const { done, value } = await worker.output.read()
    if (done || !value) throw failure(await worker.process.exited)
    line += decoder.decode(value, { stream: true })
    if (line.length > limit) throw new Error("Worker response exceeded limit")
  }
  return line
}

/** The background scheduler grants one slot per file, including during pauses and cancellation. */
export class InspectionReaders {
  readonly inlineLimit = 16 * 1024 ** 2
  private readonly idle: Worker[] = []
  private active = 0

  constructor(
    private readonly env: ComputeEnvironment,
    private readonly cwd: string,
  ) {}

  trim(workers: number) {
    while (this.idle.length && this.active + this.idle.length > workers) this.idle.pop()?.process.kill()
  }

  async read(fd: number, digest: string, inline?: Buffer): Promise<unknown> {
    // Large PKLs stay on the descriptor path to avoid allocating a second copy on the server.
    if (!inline) return decode(this.env, this.cwd, fd, digest, "inspect")
    await this.env.prepare()
    const prior = this.idle.pop()
    const worker = prior?.process.exitCode === null ? prior : startWorker(this.env, this.cwd, "inspect-stream")
    const timeout = setTimeout(() => worker.process.kill(), 180_000)
    this.active++
    try {
      worker.process.stdin.write(`${digest} ${inline.length}\n`)
      worker.process.stdin.write(inline)
      await worker.process.stdin.flush()
      const result: unknown = JSON.parse(await responseLine(worker, 8 * 1024 ** 2, decodeError))
      if (++worker.uses < 64) this.idle.push(worker)
      else worker.process.kill()
      return result
    } catch (error) {
      worker.process.kill()
      if (error instanceof UserError) throw error
      throw new UserError("分析索引进程中断，请检查读取环境和可用内存。", 503)
    } finally {
      clearTimeout(timeout)
      this.active--
    }
  }
}

/** The worker never reads source files. Only one window may be in flight on its pipe. */
export class WindowReader {
  private worker?: Worker
  private idle?: ReturnType<typeof setTimeout>
  private queue = Promise.resolve()
  private readonly pending = new Map<
    string,
    { consumers: Set<AbortSignal>; result: Promise<WindowData | IncrementalData> }
  >()

  constructor(
    private readonly env: ComputeEnvironment,
    private readonly cwd: string,
  ) {}

  get busy() {
    return this.pending.size > 0
  }

  get active() {
    return this.worker?.process.exitCode === null
  }

  close() {
    clearTimeout(this.idle)
    this.worker?.process.kill()
    this.worker = undefined
  }

  read(query: WindowQuery, part: number, signal: AbortSignal): Promise<WindowData>
  read(query: IncrementalRequest, part: number, signal: AbortSignal): Promise<IncrementalData>
  read(query: Query, part: number, signal: AbortSignal) {
    const key =
      "phase" in query
        ? [query.digest, query.cycle, query.phase, query.stepMV, query.method ?? "measured"].join("/")
        : [query.digest, query.cycle, query.start, query.end, query.budget].join("/")
    const prior = this.pending.get(key)
    if (prior) {
      prior.consumers.add(signal)
      return prior.result
    }
    if (this.pending.size >= 24) throw new UserError("当前读取请求较多，请稍后重试。", 429)
    const consumers = new Set([signal])
    const result = this.queue
      .then(async () => {
        if ([...consumers].every((c) => c.aborted)) throw new UserError("已取消本次读取。", 409)
        await this.env.prepare()
        return this.exchange(query, part)
      })
      .finally(() => {
        this.pending.delete(key)
      })
    this.pending.set(key, { consumers, result })
    this.queue = result.then(
      () => {},
      () => {},
    )
    return result
  }

  private async exchange(query: Query, part: number) {
    clearTimeout(this.idle)
    if (!this.active) this.worker = startWorker(this.env, this.cwd, "windows")
    const worker = this.worker
    if (!worker) throw new UserError("无法启动信号读取进程。", 503)
    const timeout = setTimeout(() => worker.process.kill(), 30_000)
    try {
      worker.process.stdin.write(`${JSON.stringify({ ...query, part })}\n`)
      await worker.process.stdin.flush()
      // Finish a started exchange even if the browser moved away. Never reuse a partial response.
      const line = await responseLine(worker, 2 * 1024 ** 2, (code) =>
        code === 14 ? new InvalidCacheError() : new Error("Reader stopped"),
      )
      const data = "phase" in query ? checkIncremental(line, query) : checkWindow(line, query)
      this.idle = setTimeout(() => this.close(), 60_000)
      return data
    } catch (error) {
      this.close()
      if (error instanceof InvalidCacheError) throw error
      throw new UserError("信号读取进程中断，请重试。如仍失败，请检查读取环境和磁盘。", 503)
    } finally {
      clearTimeout(timeout)
    }
  }
}

/** The decoder is short-lived and receives an already opened read-only descriptor. */
export async function decode(
  env: ComputeEnvironment,
  dir: string,
  fd: number,
  digest: string,
  action: "decode" | "inspect" = "decode",
): Promise<unknown> {
  await env.prepare()
  const child = Bun.spawn({ ...env.command(action, digest), cwd: dir, stdin: fd, timeout: 180_000 })
  const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()])
  if (code === 0) return JSON.parse(output)
  throw decodeError(code)
}

export function decodeError(code: number) {
  switch (code) {
    case 10:
      return new UserError("不支持此 PKL 的对象或信号结构，请确认文件完整且符合 BatteryLife 格式。", 422)
    case 11:
      return new UserError("源文件在读取期间已变化，请刷新索引。", 409)
    case 12:
      return new UserError("缓存空间不足，请释放计算目录所在磁盘的空间。", 507)
    case 13:
      return new UserError("电芯解码超出可用内存，请减小单文件规模。", 413)
    default:
      return new UserError(`电芯解码中断（退出码 ${code}），请检查内存、磁盘或文件规模。`, 503)
  }
}
