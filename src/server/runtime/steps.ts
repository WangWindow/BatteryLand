import { join } from "node:path"
import { UserError } from "../errors"
import { diagnostic } from "./diagnostic"
import { type ComputeEnvironment, workerStorage } from "./environments"

const reasons: Record<string, string> = {
  graph: "需要单输入单输出的标准 ONNX 计算图，不支持自定义算子域、子图、稀疏权重或控制流。",
  external: "仅接受权重内嵌的单个 ONNX 文件，请合并外部权重后重新导出。",
  inputs: "输入应为 float32，形状 [1, N, 3, P]。N 为 1 至 200，P 为 16 至 512 的偶数。",
  output: "输出应为 float32，形状 [1] 或 [1, 1]，单位为圈。",
}

function modelProblem(code: string) {
  const counts = /^arity (\d+) (\d+)$/.exec(code)
  if (counts) return `检测到 ${counts[1]} 个输入、${counts[2]} 个输出。请导出单输入、单输出的 EOL 模型。`
  const tensor = /^(inputs|output) ([a-z0-9_]{1,32} \[[0-9?, .-]{0,184}\])$/.exec(code)
  if (tensor?.[1] && tensor[2]) {
    const label = tensor[1] === "inputs" ? "输入" : "输出"
    const dynamic = tensor[2].includes("?") ? "请在导出时固定动态维度。" : ""
    return `检测到${label} ${tensor[2]}。${reasons[tensor[1]]}${dynamic}`
  }
  return Object.hasOwn(reasons, code) ? reasons[code] : undefined
}

function weightProblem(output: string) {
  const messages: Record<string, string> = {
    scale: "缺少有效标签缩放参数，请手动填写均值和标准差，或选择仅微调。",
    archive: "文件格式无效，请核对扩展名与内容。仅接受 safetensors、纯数值 NPZ 或 PyTorch 张量归档。",
    state: "只支持纯张量 state_dict。请保存 model.state_dict() 的 ZIP 格式或使用 safetensors。",
    attention: "注意力投影与隐藏维度不匹配，请核对 CPTransformer 的隐藏维度和头数。",
    unexpected: "存在模型未登记的张量或重复层名，请核对模型实现与参数。",
    dtype: "权重应为实数浮点张量（FP16、BF16、FP32 或 FP64）。",
    size: "文件展开后超过 32 MiB 或张量数超过 512。",
    nonfinite: "权重中存在 NaN 或无穷值。",
    output: "CUDA 检查未返回每块电池一个有限寿命估计。",
  }
  const reason = Object.hasOwn(messages, output) && messages[output]
  if (reason) return reason
  const mismatch = /^shape ([A-Za-z0-9_.]{1,200}) (\[[0-9, ]{1,96}\]) (\[[0-9, ]{1,96}\])$/.exec(output)
  if (mismatch) return `参数 ${mismatch[1]} 的形状为 ${mismatch[2]}，模型要求 ${mismatch[3]}。请核对输入和隐藏维度。`
  if (/^missing [A-Za-z0-9_.]{1,200}$/.test(output)) return `缺少参数 ${output.slice(8)}，请核对网络层数与模型实现。`
  return "权重检查未通过，请核对文件、模型结构和归一化方式。"
}

/** Pass only job-local files to the worker. A separate process is not a sandbox for untrusted models. */
export async function runStep(
  env: ComputeEnvironment,
  dir: string,
  action: "export" | "package" | "validate" | "predict" | "diagnose" | "weights",
  signal: AbortSignal,
  gpu?: string,
) {
  signal.throwIfAborted()
  const command = env.command(action, String(process.pid))
  const temp = join(dir, "tmp")
  const child = Bun.spawn({
    ...command,
    cwd: dir,
    env: {
      ...command.env,
      CUDA_VISIBLE_DEVICES: gpu ?? "",
      CUBLAS_WORKSPACE_CONFIG: ":4096:8",
      ...workerStorage(temp),
    },
    stdin: "ignore",
    stderr: "pipe",
    signal,
    timeout: action === "validate" ? 60_000 : action === "export" || action === "package" ? 240_000 : 900_000,
  })
  const [code, output, hint] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    diagnostic(child.stderr),
  ])
  signal.throwIfAborted()
  if (code === 0) return
  if (code === 20 && action === "weights") throw new UserError(weightProblem(output.trim()), 422)
  if (code === 18) throw new UserError("无法初始化 NVIDIA 显卡，请检查显卡驱动与 CUDA 版本。", 503)
  if (code === 17) throw new UserError(modelProblem(output.trim()) ?? "模型格式不受支持。", 422)
  if (code === 12) throw new UserError("无法暂存计算产物，请释放计算目录所在磁盘的空间。", 507)
  if (code === 13) throw new UserError("计算超出可用内存。", 413)
  if (action === "weights") throw new UserError(`无法检查权重，请核对文件与 CUDA 环境。${hint}`, 422)
  if (action === "package") throw new UserError(`推理包核对或耗时测量失败，请检查运行环境和可用资源。${hint}`, 503)
  if (action === "diagnose") throw new UserError(`特征诊断失败，请核对已选源权重、输入规格和计算环境。${hint}`, 422)
  if (action === "validate")
    throw new UserError(`模型未能通过 ONNX 检查和 CPU 试运行。请检查格式、算子、输入输出和资源用量。${hint}`, 422)
  throw new UserError(
    `ONNX ${action === "export" ? "转换或精度核对" : "推理"}未完成（退出码 ${code}${hint}），请检查环境和模型兼容性。`,
    503,
  )
}
