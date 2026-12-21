import { open } from "node:fs/promises"
import { join } from "node:path"
import { featureVersion } from "../../contracts/compute/training"
import type { ExperimentConfig } from "../../contracts/http/experiments"
import { fingerprint } from "../data/catalog"
import { readableError } from "../data/cells"
import type { Signals } from "../data/signals"
import { UserError } from "../errors"
import type { Plan } from "../experiments/plan"
import type { ComputeEnvironment } from "../runtime/environments"
import { decodeError } from "../runtime/python"
import type { FeatureCache } from "../storage/features"
import { availableBytes } from "../storage/paths"

/**
 * 域诊断的输入：逐块电芯提取观察窗口内的充放电曲线（与平台的曲线构造相同），
 * 写成一个 float32 文件交给分析进程。特征按内容摘要缓存在计算目录。
 */

const prefix = 3 * Float64Array.BYTES_PER_ELEMENT
export function inputBytes(cycles: number, points: number) {
  return cycles * 3 * points * Float32Array.BYTES_PER_ELEMENT
}

export function recordBytes(cycles: number, points: number) {
  return prefix + inputBytes(cycles, points)
}

export function readFeatures(bytes: Uint8Array, eol: number | null) {
  const header = new DataView(bytes.buffer, bytes.byteOffset, prefix)
  const value = (index: number) => {
    const n = header.getFloat64(index * 8, true)
    return Number.isFinite(n) ? n : null
  }
  const highest = value(2)
  if (eol !== null && highest !== null && highest >= eol)
    throw new UserError(`窗口内的原始循环号 ${highest} 已达到 EOL（${eol} 圈）。请缩短窗口并核对编号。`, 422)
  return { window: { first: value(0), last: value(1) }, values: bytes.subarray(prefix) }
}

export async function extract(
  env: ComputeEnvironment,
  dir: string,
  fd: number,
  digest: string,
  name: string,
  config: ExperimentConfig,
  signal: AbortSignal,
) {
  const { early_cycles: cycles, points_per_cycle: points } = config
  const child = Bun.spawn({
    ...env.command("features", digest, name, String(cycles), String(points)),
    cwd: dir,
    signal,
    stdin: fd,
    timeout: 180_000,
  })
  const [code, bytes] = await Promise.all([child.exited, new Response(child.stdout).bytes()])
  signal.throwIfAborted()
  if (code === 15) {
    const { cycle, phase } = JSON.parse(new TextDecoder().decode(bytes))
    throw new UserError(
      `第 ${cycle} 条循环记录缺少有效的${phase === "charge" ? "充电" : "放电"}信号。请调整观察圈数或重新划分。`,
      422,
    )
  }
  if (code !== 0) throw decodeError(code)
  if (bytes.length !== recordBytes(cycles, points)) throw new UserError("电芯特征长度与本次输入不符。", 422)
  return bytes
}

export async function prepareInputs(
  config: ExperimentConfig,
  cells: Plan["cells"],
  dir: string,
  signals: Signals,
  env: ComputeEnvironment,
  cache: FeatureCache,
  signal: AbortSignal,
  progress: (done: number, reused: number) => void,
) {
  const { early_cycles: cycles, points_per_cycle: points } = config
  const perCell = inputBytes(cycles, points)
  const required = cells.length * perCell
  if ((await availableBytes(dir)) < required) {
    throw new UserError(
      `输入文件需要约 ${Math.ceil(required / 1024 ** 2)} MiB。计算目录可用空间不足，请清理缓存或更换计算盘。`,
      507,
    )
  }
  await signals.verifyLabels(cells, signal)
  const output = await open(join(dir, "inputs.f32"), "wx")
  let reused = 0
  try {
    for (const [index, cell] of cells.entries()) {
      signal.throwIfAborted()
      try {
        const { result } = await signals.withCell(
          cell.sourceId,
          cell.liveId,
          async (fd, digest) => {
            if (digest !== cell.digest) throw new UserError("文件内容与保存的版本不一致，请重新检查数据。", 409)
            signal.throwIfAborted()
            const key = fingerprint([featureVersion(config), "record-3", digest, cell.name, cycles, points])
            const saved = await cache.get(key, recordBytes(cycles, points))
            if (saved) {
              reused++
              return saved
            }
            const values = await extract(env, dir, fd, digest, cell.name, config, signal)
            await cache.put(key, values, (cells.length - index) * perCell)
            return values
          },
          signal,
        )
        const { window, values } = readFeatures(result, cell.eol)
        cell.window = window
        await output.writeFile(values)
        progress(index + 1, reused)
      } catch (error) {
        signal.throwIfAborted()
        const failure = readableError(error)
        throw new UserError(`${cell.name} · ${failure.message}`, failure.status)
      }
    }
  } finally {
    await output.close()
  }
}
