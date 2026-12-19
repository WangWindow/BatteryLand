import { join } from "node:path"
import { UserError } from "../errors"
import { diagnostic } from "./diagnostic"
import { type ComputeEnvironment, workerStorage } from "./environments"

/** Pass only job-local files to the worker. A separate process is not a sandbox for untrusted models. */
export async function runStep(env: ComputeEnvironment, dir: string, signal: AbortSignal, gpu?: string) {
  signal.throwIfAborted()
  const command = env.command("diagnose", String(process.pid))
  const child = Bun.spawn({
    ...command,
    cwd: dir,
    env: {
      ...command.env,
      CUDA_VISIBLE_DEVICES: gpu ?? "",
      CUBLAS_WORKSPACE_CONFIG: ":4096:8",
      ...workerStorage(join(dir, "tmp")),
    },
    stdin: "ignore",
    stderr: "pipe",
    signal,
    timeout: 900_000,
  })
  const [code, , hint] = await Promise.all([child.exited, new Response(child.stdout).text(), diagnostic(child.stderr)])
  signal.throwIfAborted()
  if (code === 0) return
  if (code === 18) throw new UserError("无法初始化 NVIDIA 显卡，请检查显卡驱动与 CUDA 版本。", 503)
  if (code === 12) throw new UserError("无法暂存计算产物，请释放计算目录所在磁盘的空间。", 507)
  if (code === 13) throw new UserError("计算超出可用内存。", 413)
  throw new UserError(`特征诊断失败，请核对已选源权重、输入规格和计算环境。${hint}`, 422)
}
