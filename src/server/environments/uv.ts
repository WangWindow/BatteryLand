import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import {
  type ChangePackages,
  type CreateEnvironment,
  type CudaBuild,
  type Purpose,
  type PythonPackage,
  packageKey,
  type Recommendations,
  recommended,
} from "../../contracts/http/environments"
import type { Config } from "../config"
import { UserError } from "../errors"

const diagnostics: [RegExp, string][] = [
  [/no space left|disk quota exceeded|os error (?:28|112|122)\b/i, "请释放计算目录或 uv 缓存所在磁盘的空间。"],
  [
    /permission denied|access is denied|read-only file system|os error (?:5|13|30)\b/i,
    "请检查计算目录和依赖缓存的读写权限。",
  ],
  [
    /invalid peer certificate|certificate verify failed|unknownissuer/i,
    "依赖仓库的证书验证失败，请核对服务器时间和证书配置。",
  ],
  [/externally.managed|system python/i, "此环境由系统管理，请新建虚拟环境。"],
  [
    /would make the requirement|uninstall.*(no record|record file)|no record file/i,
    "该包由其他工具管理，请使用原来的包管理器修改。",
  ],
  [/hash mismatch|does not match (?:the )?hash|mismatched hashes/i, "下载文件的校验值与锁文件不符，请核对依赖源。"],
  [
    /lockfile .*needs to be updated|unable to find lockfile|failed to parse .*uv\.lock/i,
    "请确认计算目录中的 pyproject.toml 和 uv.lock 来自同一版本。",
  ],
  [
    /network connectivity is disabled|offline mode|not (?:available|found) in (?:the )?cache/i,
    "本机缺少所需依赖，请联网后重新准备此环境。",
  ],
  [
    /no interpreter found|no (?:suitable|compatible) python|python downloads are disabled/i,
    "未找到指定的 Python。请检查解释器路径或联网创建虚拟环境。",
  ],
  [
    /failed to fetch|failed to download|timed? out|dns error|error sending request|connection refused/i,
    "请检查服务器到依赖仓库的网络连接和代理配置。",
  ],
  [
    /no solution found|not available|no matching distribution|no wheels|unsatisfiable/i,
    "没有匹配的二进制包或依赖冲突，请核对包名、Python 和 CUDA 版本。",
  ],
  [/unexpected argument|invalid value/i, "当前 uv 不支持所选选项，请更新 uv 或改用已有环境。"],
]

/** 依赖源地址里可能带着用户名和密码，写进日志之前去掉：从 :// 到主机名之前的最后一个 @ 之间都算。 */
export function redact(line: string) {
  return line
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/]+@/gi, "$1***@")
    .replace(/([?&](?:access_token|token|api[_-]?key|password|signature|x-amz-signature|sig)=)[^&\s#]+/gi, "$1***")
}

/** 按行读一个输出流。回车符开头的进度条刷新留在行内，由控制台显示时覆盖当前一行。 */
async function lines(stream: ReadableStream<Uint8Array>, read: (line: string) => void) {
  const decoder = new TextDecoder()
  let pending = ""
  for await (const chunk of stream) {
    const split = (pending + decoder.decode(chunk, { stream: true })).split(/\r?\n/)
    pending = (split.pop() ?? "").slice(-16384)
    for (const line of split) read(line)
  }
  const last = pending + decoder.decode()
  if (last) read(last)
}

/** Translate a bounded stderr stream into known messages for the notice; every line also goes to the operation log. */
async function syncProgress(
  stream: ReadableStream<Uint8Array>,
  report: (message: string) => void,
  log?: (line: string) => void,
) {
  let cause = diagnostics.length
  let downloaded = 0
  const read = (line: string) => {
    log?.(redact(line))
    line = line.trim()
    for (let i = 0; i < cause; i++) {
      if (diagnostics[i]?.[0].test(line)) cause = i
    }
    if (/^Resolved \d+ packages?\b/.test(line)) report("已解析软件包，正在准备依赖")
    else if (/^Downloading (?:cpython|pypy)-/.test(line)) report("正在下载 Python 解释器")
    else if (/^Downloading /.test(line)) {
      const item = /^Downloading ([\w.-]{1,64}) \(([\d.]+)([KMGT]iB)\)$/i.exec(line)
      report(item ? `正在下载 ${item[1]}（${item[2]} ${item[3]}）` : `正在下载依赖，已完成 ${downloaded} 项`)
    } else if (/^Downloaded /.test(line)) report(`已下载 ${++downloaded} 项，正在准备依赖`)
    else if (/^Prepared \d+ packages?\b/.test(line)) report("正在安装依赖")
    else if (/^(Installed|Checked) \d+ packages?\b/.test(line)) report("已完成依赖同步")
  }
  await lines(stream, read)
  return diagnostics[cause]?.[1]
}

export interface InstallContext {
  signal: AbortSignal
  /** 进度说明，显示在环境页的横幅上。 */
  report: (message: string) => void
  /** 本次操作的输出：uv 的每一行。 */
  log?: (line: string) => void
}

/** The same manifest supplies the UI's suggestions and the installer arguments. */
export function profiles(dir: string): Recommendations {
  const { project, tool } = Bun.TOML.parse(readFileSync(join(dir, "pyproject.toml"), "utf8")) as {
    project: {
      dependencies: string[]
      "optional-dependencies": Record<"platform" | "onnx" | "federation", string[]>
    }
    tool: { batteryland: { torch: string } }
  }
  function pinned(input: string[]) {
    const requirements = input.map((spec) => spec.replace(/;.*/, "").trim())
    if (requirements.some((spec) => !/^[a-z][a-z0-9.-]*==[0-9][\w.+-]*$/i.test(spec)))
      throw new Error("请核对计算依赖清单。")
    return requirements
  }
  const extra = project["optional-dependencies"]
  const reader = pinned(project.dependencies)
  const torch = tool.batteryland.torch
  if (!/^torch>=[\d.]+,<[\d.]+$/.test(torch)) throw new Error("请核对 PyTorch 的版本范围。")
  return {
    reader,
    // 实验由 deeplatform 在训练环境里执行，它的依赖随训练环境一起安装
    platform: pinned(extra.platform),
    onnx: pinned(extra.onnx),
    federation: pinned(extra.federation),
    training: [...reader, ...pinned(extra.platform), ...pinned(extra.onnx), torch],
  }
}

export function checkTorchOptions(purpose?: Purpose, cuda?: CudaBuild, version?: string) {
  if (purpose !== "training" && (cuda || version)) throw new UserError("仅在安装 PyTorch 时指定 CUDA 版本。")
  if (version && (!cuda || !/^\d+(?:\.\d+){1,2}$/.test(version)))
    throw new UserError("请选择 CUDA，并填写 PyTorch 发行版本号，例如 2.11.0。")
}

function installerEnv(config: Config) {
  // Do not inherit settings that can redirect a write to a different Python installation or target.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(UV_|PIP_|PYTHON|VIRTUAL_ENV|CONDA_PREFIX)/i.test(key) ||
        /^UV_(OFFLINE|HTTP_TIMEOUT|HTTP_RETRIES|SYSTEM_CERTS|INDEX_URL|DEFAULT_INDEX|EXTRA_INDEX_URL|INDEX|FIND_LINKS|NO_INDEX|NATIVE_TLS)$/i.test(
          key,
        ),
    ),
  )
  const temp = join(config.workDir, "tmp")
  return {
    ...env,
    TMPDIR: temp,
    TEMP: temp,
    TMP: temp,
    UV_CACHE_DIR: (config.distribution === "source" && process.env.UV_CACHE_DIR) || join(config.workDir, "uv-cache"),
    UV_PYTHON_INSTALL_DIR: join(config.workDir, "python"),
  }
}

export class PackageInstaller {
  readonly recommendations
  readonly tool: string | null

  constructor(private readonly config: Config) {
    const bundledTool = join(config.computeDir, "tools", process.platform === "win32" ? "uv.exe" : "uv")
    this.tool = config.distribution === "source" ? Bun.which("uv") : existsSync(bundledTool) ? bundledTool : null
    this.recommendations = profiles(config.computeDir)
  }

  private async run(args: string[], context: InstallContext, constraints?: string) {
    if (!this.tool) throw new UserError("未找到 uv，可登记已有解释器。源码启动时请先安装 uv。", 503)
    context.signal.throwIfAborted()
    const timeout = args.includes("--torch-backend") ? 3600000 : 1200000
    const started = performance.now()
    const process = Bun.spawn({
      cmd: [this.tool, ...args, "--no-config", "--no-progress", "--color", "never"],
      env: installerEnv(this.config),
      cwd: join(this.config.workDir, "tmp"),
      windowsHide: true,
      signal: context.signal,
      timeout,
      stdin: constraints ? new TextEncoder().encode(constraints) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    })
    const output = lines(process.stdout, (line) => context.log?.(redact(line)))
    const errors = syncProgress(process.stderr, context.report, context.log)
    const [code, , cause] = await Promise.all([process.exited, output, errors])
    context.signal.throwIfAborted()
    if (code !== 0)
      throw new UserError(
        performance.now() - started >= timeout
          ? "安装超时，请检查网络后重试。"
          : (cause ?? "uv 操作失败，请检查依赖源、解释器和目录权限。"),
        503,
      )
  }

  create(root: string, input: CreateEnvironment, context: InstallContext) {
    context.report(`正在创建 Python ${input.python} 虚拟环境`)
    return this.run(["venv", "--no-project", "--python", input.python, root], context)
  }

  async change(path: string, current: PythonPackage[], request: ChangePackages, context: InstallContext) {
    const args = [
      "pip",
      request.action === "uninstall" ? "uninstall" : "install",
      "--python",
      path,
      "--no-python-downloads",
    ]
    const installed = new Map(current.map((item) => [packageKey(item.name), item.version]))
    const name = request.action === "recommend" ? "" : packageKey(request.name)
    if (request.action === "uninstall") {
      if (!installed.has(name)) throw new UserError("未在此环境中找到该软件包。", 409)
      context.report(`正在卸载 ${name}`)
      return this.run([...args, name], context)
    }
    const { cuda } = request
    const profile = request.action === "recommend" ? request.purpose : name === "torch" ? "training" : undefined
    const torch = request.action === "recommend" ? request.torch : name === "torch" ? request.version : undefined
    checkTorchOptions(profile, cuda, torch)
    const specs: string[] = []
    const constraints: string[] = []
    if (request.action === "recommend") {
      for (const spec of recommended(this.recommendations, request.purpose, request.includeExport, installed)) {
        if (spec.startsWith("torch>=")) continue
        const key = packageKey(spec.slice(0, spec.indexOf("==")))
        const version = installed.get(key)
        if (version && !request.align) {
          if (/^[a-zA-Z0-9._+!-]+$/.test(version)) constraints.push(`${key}==${version}`)
        } else specs.push(spec)
      }
    } else if (name !== "torch") {
      specs.push(name + (request.version ? `==${request.version}` : ""))
      if (request.action === "upgrade") args.push("--upgrade-package", name)
    }

    const existing = installed.get("torch")
    if (cuda) {
      args.push("--torch-backend", cuda)
      if (existing) args.push("--reinstall-package", "torch", "--upgrade-package", "torch")
      const build = torch ? `torch==${torch}` : this.recommendations.training.find((p) => p.startsWith("torch>="))
      if (!build) throw new UserError("推荐依赖中缺少 PyTorch。", 503)
      specs.push(build)
    } else {
      if (name === "torch" || (profile === "training" && (!existing || existing.includes("+cpu"))))
        throw new UserError("请选择要安装的 PyTorch CUDA 构建。已自行安装的环境可以直接检查。")
      // Prevent transitive dependencies from adding CPU PyTorch or replacing a locally chosen build.
      constraints.push(existing && /^[\w.+!-]+$/.test(existing) ? `torch==${existing}` : "torch<0")
    }
    if (!specs.length) return
    context.report(`正在解析 ${specs.length} 项直接依赖`)
    args.push("--no-build", "--link-mode", "copy")
    if (constraints.length) args.push("--constraints", "-")
    await this.run([...args, ...specs], context, constraints.length ? `${constraints.join("\n")}\n` : undefined)
  }
}
