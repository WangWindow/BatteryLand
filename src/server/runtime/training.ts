import { join } from "node:path"
import Ajv from "ajv"
import { type TrainingEvent, type TrainingPacket, trainingEventSchema } from "../../contracts/compute/training"
import type { ExperimentConfig } from "../../contracts/http/experiments"
import { UserError } from "../errors"
import { diagnostic } from "./diagnostic"
import { type ComputeEnvironment, workerStorage } from "./environments"
import { decodeError } from "./python"

const validEvent = new Ajv().compile<TrainingPacket>(trainingEventSchema)
const invalidOutput = () => new UserError("训练进程返回的进度与配置不符。请核对计算环境版本。", 503)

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
  config: ExperimentConfig,
  signal: AbortSignal,
) {
  const { early_cycles: cycles, points_per_cycle: points } = config
  const child = Bun.spawn({
    ...env.command("features", digest, String(cycles), String(points)),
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
      `第 ${cycle} 条循环记录缺少有效的${phase === "chargeAh" ? "充电" : "放电"}信号。请调整观察圈数或重新划分。`,
      422,
    )
  }
  if (code !== 0) throw decodeError(code)
  if (bytes.length !== recordBytes(cycles, points)) throw new UserError("电芯特征长度与本次输入不符。", 422)
  return bytes
}

/** Consume bounded JSONL records. Progress is monotonic and checked against the submitted plan. */
export async function train(
  env: ComputeEnvironment,
  dir: string,
  epochs: number,
  signal: AbortSignal,
  record: (item: TrainingEvent) => void,
  validationCount: number,
  clientGroups: { validation: number; labels: (number | null)[] }[],
  gpu: string,
  stopping?: { delta: number; patience: number; leastEpoch: number },
) {
  const clientCount = clientGroups.length
  // Test labels stay in the service. Consume predictions in each client's frozen member order.
  const holdout = clientGroups.map(({ labels }) => ({ labels, offset: 0, total: 0 }))
  const command = env.command("train", String(process.pid))
  const temp = join(dir, "tmp")
  const child = Bun.spawn({
    ...command,
    env: {
      ...command.env,
      ...workerStorage(temp),
      CUDA_VISIBLE_DEVICES: gpu,
      CUBLAS_WORKSPACE_CONFIG: ":4096:8",
    },
    cwd: dir,
    signal,
    stdin: "ignore",
    stderr: "pipe",
  })
  const failure = diagnostic(child.stderr)
  let started = false
  let iteration = 0
  let selected = 0
  let best = Infinity
  let evaluating = false
  let stale = 0
  let stopped = false
  const processLine = (line: string) => {
    signal.throwIfAborted()
    if (line.length > 4096) throw invalidOutput()
    const event: unknown = JSON.parse(line)
    if (!validEvent(event) || evaluating) throw invalidOutput()
    switch (event.kind) {
      case "started":
        if (started) throw invalidOutput()
        started = true
        break
      case "batch":
        if (!started || stopped || event.epoch !== iteration + 1 || event.epoch > epochs) throw invalidOutput()
        break
      case "phase":
        if (clientCount || !started || event.epoch !== iteration + 1 || event.epoch > epochs) throw invalidOutput()
        break
      case "holdout": {
        const group = holdout[event.client - 1]
        if (
          !started ||
          stopped ||
          event.epoch !== iteration + 1 ||
          event.epoch > epochs ||
          !group ||
          group.offset !== event.offset
        )
          throw invalidOutput()
        for (const prediction of event.predictions) {
          const actual = group.labels[group.offset++]
          if (actual == null) throw invalidOutput()
          group.total += Math.abs(prediction - actual)
        }
        return
      }
      case "epoch":
        if (stopped || !started || event.epoch !== iteration + 1 || event.epoch > epochs) throw invalidOutput()
        if ((event.clients?.length ?? 0) !== clientCount || event.clients?.some((c, i) => c.client !== i + 1))
          throw invalidOutput()
        iteration = event.epoch
        if ((event.validation !== null) !== Boolean(validationCount)) throw invalidOutput()
        for (const client of event.clients ?? []) {
          const group = holdout[client.client - 1]
          if (
            !group ||
            client.test !== null ||
            group.offset !== group.labels.length ||
            !Number.isFinite(group.total) ||
            (client.validation !== null) !== Boolean(clientGroups[client.client - 1]?.validation)
          )
            throw invalidOutput()
          client.test = group.offset ? group.total / group.offset : null
          group.offset = 0
          group.total = 0
        }
        if ((event.monitor !== undefined) !== !!(stopping && validationCount)) throw invalidOutput()
        if (event.validation !== null) {
          const value = event.monitor ?? event.validation
          if (value < best - (stopping?.delta ?? 0)) {
            best = value
            selected = iteration
            stale = 0
          } else if (stopping && iteration > stopping.leastEpoch) stopped = ++stale >= stopping.patience
        }
        break
      case "evaluating":
        if (!started || (!stopped && iteration !== epochs) || event.bestEpoch !== selected) throw invalidOutput()
        evaluating = true
        break
    }
    record(event)
  }
  try {
    const decoder = new TextDecoder()
    let buffered = ""
    for await (const chunk of child.stdout) {
      const lines = (buffered + decoder.decode(chunk, { stream: true })).split("\n")
      buffered = lines.pop() ?? ""
      if (buffered.length > 4096) throw invalidOutput()
      for (const line of lines) processLine(line)
    }
    const [code, hint] = await Promise.all([child.exited, failure])
    signal.throwIfAborted()
    const phase = !started ? "加载模型" : evaluating ? "模型评估" : clientCount ? "联邦模拟" : "训练"
    if (code === 12) throw new UserError("无法暂存训练产物，请释放计算目录所在磁盘的空间。", 507)
    if (code === 18) throw new UserError("无法初始化所选 GPU，请检查驱动与 CUDA 版本，或更换设备。", 503)
    if (code === 19) throw new UserError("GPU 显存不足，请减小批次或模型宽度，或更换设备。", 413)
    if (code === 13) throw new UserError("本次训练可用内存不足，请减小批次或模型宽度。", 413)
    if (code === 10) throw new UserError(`${phase}中出现无效的数值或形状，请检查数据、模型和学习率。${hint}`, 422)
    if (code !== 0) throw new UserError(`${phase}中断（退出码 ${code}${hint}），请检查计算环境和可用内存。`, 503)
    if (!evaluating || buffered) throw invalidOutput()
  } finally {
    if (child.exitCode === null) child.kill()
    await Promise.allSettled([child.exited, failure])
  }
}
