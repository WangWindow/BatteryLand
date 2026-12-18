import { copyFile, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { StudyReport, StudySpec } from "../../contracts/http/studies"
import { UserError } from "../errors"
import { diagnostic } from "../runtime/diagnostic"
import { type ComputeEnvironment, workerStorage } from "../runtime/environments"
import { decodeError } from "../runtime/python"
import { checkedFile, runDirectory, weightDirectory } from "../storage/artifacts"
import type { Inputs, StudyFile } from "./inputs"

export interface Prepared extends StudyFile {
  index: number
  digest: string
  cached: boolean
}

export async function extract(
  env: ComputeEnvironment,
  dir: string,
  fd: number,
  digest: string,
  index: number,
  spec: StudySpec,
  architecture: Inputs["architecture"],
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const args = [
    index,
    spec.stride,
    spec.limit,
    architecture?.early_cycles ?? 0,
    architecture?.points_per_cycle ?? 0,
  ].map(String)
  const child = Bun.spawn({
    ...env.command("study-cell", String(process.pid), digest, ...args),
    cwd: dir,
    stdin: fd,
    stdout: "ignore",
    signal,
    timeout: 360000,
  })
  const code = await child.exited
  signal.throwIfAborted()
  if (code === 17)
    throw new UserError(architecture ? "没有输入窗口包含完整充放电信号。" : "没有可提取的循环记录。", 422)
  if (code !== 0) throw decodeError(code)
}

async function step(
  env: ComputeEnvironment,
  dir: string,
  action: "study-report" | "study-embed",
  signal: AbortSignal,
  gpu?: string,
) {
  signal.throwIfAborted()
  const launch = env.command(action, String(process.pid))
  const child = Bun.spawn({
    ...launch,
    cwd: dir,
    stdin: "ignore",
    signal,
    timeout: 1800000,
    stderr: "pipe",
    stdout: "ignore",
    env: {
      ...launch.env,
      CUDA_VISIBLE_DEVICES: gpu ?? "",
      CUBLAS_WORKSPACE_CONFIG: ":4096:8",
      ...workerStorage(join(dir, "tmp")),
    },
  })
  const [exit, hint] = await Promise.all([child.exited, diagnostic(child.stderr)])
  signal.throwIfAborted()
  if (exit === 18) throw new UserError("模型特征提取需要可用的 NVIDIA 显卡和 CUDA 版 PyTorch。", 409)
  if (exit === 12) throw new UserError("计算目录空间不足，请清理缓存。", 507)
  if (exit === 13) throw new UserError("样本超过可用内存，请增大循环步长或降低每块电池的采样上限。", 413)
  if (exit !== 0)
    throw new UserError(
      (action === "study-embed"
        ? "模型窗口编码失败，请核对源权重与输入。"
        : "未完成特征统计与投影，请核对有效样本数和特征选择。") + hint,
      422,
    )
}

export async function writePlan(
  dir: string,
  dataDir: string,
  inputs: Inputs,
  files: Prepared[],
  spec: StudySpec,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  if (spec.weights && files.some((f) => !f.cached)) {
    const { id, checkpoint, digest } = spec.weights
    const root = inputs.external ? weightDirectory(dataDir, id) : runDirectory(dataDir, id)
    const file = Bun.file(join(root, checkpoint))
    await checkedFile(root, { name: checkpoint, digest, bytes: file.size })
    await copyFile(join(root, checkpoint), join(dir, "weights.npz"))
  }
  await writeFile(join(dir, "study.json"), JSON.stringify({ spec, ...inputs, files }), { mode: 0o600, flag: "wx" })
}
export async function embed(env: ComputeEnvironment, dir: string, signal: AbortSignal, gpu?: string) {
  await env.prepare(signal)
  await step(env, dir, "study-embed", signal, gpu)
}

export async function report(env: ComputeEnvironment, dir: string, signal: AbortSignal) {
  await env.prepare(signal)
  await step(env, dir, "study-report", signal)
  const path = join(dir, "report.json")
  if (Bun.file(path).size > 48 * 1024 * 1024) throw new UserError("报告内容过大，请分批比较。", 413)
  const data = JSON.parse(await readFile(path, "utf8")) as StudyReport
  if (
    !Array.isArray(data.groups) ||
    !Array.isArray(data.points) ||
    data.points.length > 6000 ||
    !Number.isInteger(data.samples)
  )
    throw new UserError("域分析工作进程返回了不兼容的报告。", 503)
  return data
}
