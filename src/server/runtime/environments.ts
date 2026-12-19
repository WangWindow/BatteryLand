import { join } from "node:path"
import {
  extraIssue,
  missingExtras,
  type Purpose,
  purposeNames,
  pythonVersions,
  type TrainingExtra,
  trainingExtras,
} from "../../contracts/http/environments"
import type { EnvironmentStatus } from "../../contracts/http/signals"
import type { Config } from "../config"
import { environmentBin } from "../environments/interpreters"
import type { EnvironmentManager } from "../environments/manager"
import { EnvironmentError, UserError } from "../errors"
import type { SystemLog } from "../logs"

const windows = process.platform === "win32"

export function workerStorage(temp: string) {
  return {
    HOME: temp,
    TMPDIR: temp,
    ...(windows && { USERPROFILE: temp, LOCALAPPDATA: temp, APPDATA: temp, TEMP: temp, TMP: temp }),
  }
}

const workerEnv = {
  ...(windows && { BATTERYLAND_PARENT_PID: String(process.pid) }),
  // 模型特征提取直接导入 deeplatform 的模型类
  BATTERYLAND_PLATFORM: "",
  CUDA_VISIBLE_DEVICES: "",
  LC_ALL: "C.UTF-8",
  POLARS_MAX_THREADS: "2",
  OPENBLAS_NUM_THREADS: "1",
  OMP_NUM_THREADS: "2",
  MKL_NUM_THREADS: "2",
  FLWR_TELEMETRY_ENABLED: "0",
  MALLOC_ARENA_MAX: "2",
}

/** Keep the application usable without starting Python or resolving any packages. */
export class ComputeEnvironment {
  private checkedAt: number | null = null
  private phase: EnvironmentStatus["phase"] = null
  private startedAt = 0
  private detail: string | null = null
  private failure: string | null = null
  private pending?: { promise: Promise<void>; stop: AbortController; waiting: number }
  private readonly stop = new AbortController()
  private inUse = 0
  private state: EnvironmentStatus["state"] = "idle"
  private versions: EnvironmentStatus["versions"] = null

  constructor(
    private readonly config: Config,
    private readonly logs: SystemLog,
    private readonly manager: EnvironmentManager,
    private readonly purpose: Purpose,
  ) {}

  private get title() {
    return purposeNames[this.purpose]
  }

  get busy() {
    return !!this.pending || this.inUse > 0
  }

  /** Keep short operations outside the task queue on the same interpreter until they finish. */
  async use<T>(signal: AbortSignal, run: () => Promise<T>) {
    this.inUse++
    try {
      await this.prepare(signal)
      signal.throwIfAborted()
      return await run()
    } finally {
      this.inUse--
    }
  }

  invalidate() {
    this.state = "idle"
    this.checkedAt = null
    this.failure = null
    this.versions = null
  }

  requireSelected() {
    return this.manager.require(this.purpose)
  }

  requireExtra(extra: TrainingExtra) {
    const issue = extraIssue(extra, missingExtras(this.manager.recommendations[extra], this.versions?.packages))
    if (issue) throw new EnvironmentError("training", issue, 422)
  }

  status(): EnvironmentStatus {
    const entry = this.manager.current(this.purpose)
    const interpreter = entry?.path ?? null
    const installed = !!entry && this.manager.available(entry)
    const packages = installed && this.versions?.packages
    return {
      windows,
      interpreter,
      installed,
      updating: !!entry && this.manager.updating(entry.id),
      missing: packages
        ? Object.fromEntries(
            trainingExtras.map((key) => [key, missingExtras(this.manager.recommendations[key], packages)]),
          )
        : undefined,
      name: entry?.name ?? null,
      checkedAt: installed ? this.checkedAt : null,
      mode: entry ? (entry.kind === "managed" ? "managed" : "external") : "unavailable",
      state: installed ? this.state : "idle",
      versions: installed ? this.versions : null,
      phase: this.phase,
      startedAt: this.startedAt || null,
      elapsedMs: this.startedAt ? Date.now() - this.startedAt : 0,
      detail: this.detail,
      failure: entry && !installed ? "找不到已选的 Python 解释器，请检查环境路径。" : this.failure,
    }
  }

  close() {
    this.stop.abort()
  }

  async prepare(signal?: AbortSignal, recheck = false): Promise<void> {
    if (this.stop.signal.aborted) throw new UserError("服务正在关闭。", 503)
    signal?.throwIfAborted()
    if (this.state === "ready" && !recheck) return
    this.requireSelected()
    // Cancellation belongs to the requesting job. Shared preparation stops only after its last waiter leaves.
    if (this.pending?.stop.signal.aborted) {
      await this.pending.promise.catch(() => {})
      return this.prepare(signal, recheck)
    }
    if (!this.pending) {
      const stop = new AbortController()
      const promise = this.initialize(stop.signal).finally(() => {
        this.phase = null
        this.detail = null
        this.startedAt = 0
        this.pending = undefined
      })
      this.pending = { promise, stop, waiting: 0 }
    }
    const shared = this.pending
    shared.waiting++
    const aborted = Promise.withResolvers<never>()
    const onAbort = () => aborted.reject(signal?.reason)
    signal?.addEventListener("abort", onAbort, { once: true })
    try {
      await Promise.race([shared.promise, aborted.promise])
    } finally {
      signal?.removeEventListener("abort", onAbort)
      shared.waiting--
      if (!shared.waiting && this.pending === shared) {
        shared.stop.abort()
        await shared.promise.catch(() => {})
      }
    }
  }

  command(
    action:
      | "decode"
      | "inspect"
      | "windows"
      | "info"
      | "features"
      | "describe"
      | "study-cell"
      | "study-report"
      | "study-embed"
      | "diagnose",
    ...args: string[]
  ) {
    // Keep a managed interpreter independent of the unpacked application's absolute path.
    const { path } = this.requireSelected()
    const entry = join(this.config.computeDir, "batteryland_compute", "__main__.py")
    return {
      cmd: [path, "-I", "-B", "-u", "-X", "utf8", entry, action, ...args],
      env: {
        ...workerEnv,
        BATTERYLAND_PLATFORM: this.config.platformDir,
        ...environmentBin(path),
        ...workerStorage(join(this.config.workDir, "tmp")),
      },
      windowsHide: true,
      signal: this.stop.signal,
      stderr: "ignore" as const,
      stdout: "pipe" as const,
    }
  }

  /** deeplatform 从它自己的目录启动，接收准备好的实验目录和包之外的组件目录。 */
  platform(dir: string, components?: string) {
    const { path } = this.requireSelected()
    const storage = workerStorage(join(this.config.workDir, "tmp"))
    return {
      cmd: [
        path,
        "-B",
        "-u",
        "-X",
        "utf8",
        join(this.config.platformDir, "main.py"),
        "--experiment-dir",
        dir,
        ...(components ? ["--components", components] : []),
      ],
      cwd: this.config.platformDir,
      env: { ...workerEnv, ...environmentBin(path), ...storage, PYTHONUTF8: "1" },
      windowsHide: true,
      signal: this.stop.signal,
      stdin: "ignore" as const,
      stdout: "pipe" as const,
      stderr: "pipe" as const,
    }
  }

  private async initialize(cancel: AbortSignal) {
    const signal = AbortSignal.any([this.stop.signal, cancel])
    const training = this.purpose === "training"
    this.state = "preparing"
    this.startedAt = Date.now()
    this.failure = null
    this.logs.write("compute", "info", `正在检查 ${this.title}环境。`)
    try {
      this.phase = "probe"
      this.detail = "正在载入计算库"
      const optional = training ? trainingExtras.flatMap((key) => missingExtras(this.manager.recommendations[key])) : []
      const command = this.command("info", this.purpose, ...optional)
      if (training) command.env.CUDA_VISIBLE_DEVICES = await this.manager.devices.requireGpu()
      signal.throwIfAborted()
      const info = Bun.spawn({ ...command, signal, stdin: "ignore", timeout: 90_000 })
      const [exit, output] = await Promise.all([info.exited, new Response(info.stdout).text()])
      signal.throwIfAborted()
      if (exit === 18) throw new UserError("该 PyTorch 未启用 CUDA，请选择 CUDA 构建后安装。", 422)
      if (exit === 19)
        throw new UserError("PyTorch 无法使用所选 NVIDIA 显卡。请核对显卡驱动和 PyTorch 的 CUDA 构建。", 422)
      if (exit === 21 && /^[A-Za-z0-9_.-]{1,80}$/.test(output.trim()))
        throw new UserError(`缺少 Python 包 ${output.trim()}。请在此环境中安装依赖后重新检查。`, 422)
      if (exit === 21)
        throw new UserError(
          windows
            ? `${this.title}运行库载入失败，请检查依赖版本和 Windows x64 的 Visual C++ 运行库。`
            : `${this.title}运行库载入失败，请检查系统依赖和软件包版本。`,
          503,
        )
      if (exit !== 0) throw new Error("Compute environment probe failed")
      const versions = JSON.parse(output)
      if (
        !pythonVersions.some((v) => versions.python?.startsWith(`${v}.`)) ||
        !versions.numpy ||
        !versions.polars ||
        (this.purpose === "inference" && (!versions.onnx || !versions.onnxruntime)) ||
        (training && (!versions.torch || !versions.cuda || !versions.packages))
      )
        throw new Error("Invalid compute environment")
      this.checkedAt = Date.now()
      this.versions = versions
      this.state = "ready"
      const libraries = [`Python ${versions.python}`, `Polars ${versions.polars}`, `NumPy ${versions.numpy}`]
      if (training) libraries.push(`PyTorch ${versions.torch} · CUDA ${versions.cuda}`)
      if (versions.flower) libraries.push(`Flower ${versions.flower}`)
      if (versions.onnxruntime) libraries.push(`ONNX ${versions.onnx}`, `ONNX Runtime ${versions.onnxruntime}`)
      const duration = ((Date.now() - this.startedAt) / 1000).toFixed(1)
      this.logs.write("compute", "info", `${this.title}环境已就绪，用时 ${duration} 秒。${libraries.join("，")}。`)
    } catch (error) {
      if (signal.aborted) {
        this.state = "idle"
        throw new UserError("检查环境已取消。", 409)
      }
      this.versions = null
      this.state = "failed"
      const failure =
        error instanceof UserError
          ? error
          : new UserError(`${this.title}环境加载失败，请核对 Python 版本、推荐依赖和执行权限。`, 503)
      this.failure = failure.message
      this.logs.write("compute", "error", failure.message)
      throw new EnvironmentError(this.purpose, failure.message, failure.status)
    }
  }
}
