import { existsSync, realpathSync, statSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import {
  type PythonCandidate,
  type PythonEntry,
  type PythonPackage,
  packageKey,
  pythonVersions,
} from "../../contracts/http/environments"
import type { Config } from "../config"
import { UserError } from "../errors"

const windows = process.platform === "win32"
const binary = windows ? /^python(?:3(?:\.\d{1,2})?)?\.exe$/i : /^python(?:3(?:\.\d{1,2})?)?$/
export const venvPython = windows ? "Scripts/python.exe" : "bin/python"

function inside(root: string, path: string) {
  const rel = relative(root, path)
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/** Preserve the final symlink. Resolving bin/python would silently leave the virtual environment. */
export function interpreter(input: string) {
  const value = input.trim().replace(/^"(.+)"$/, "$1")
  if (!isAbsolute(value) || (windows && !/^[a-z]:[\\/]/i.test(value))) return
  try {
    const candidates = statSync(value).isDirectory()
      ? [join(value, venvPython), join(value, windows ? "python.exe" : "bin/python3")]
      : [value]
    for (const path of candidates) {
      if (binary.test(basename(path)) && existsSync(path) && statSync(path).isFile()) {
        return join(realpathSync(dirname(path)), basename(path))
      }
    }
  } catch {
    // A missing executable is a recoverable condition, including after a disk is disconnected.
  }
}

export function environmentBin(path: string) {
  const folder = dirname(path)
  const root = windows && basename(folder).toLowerCase() !== "scripts" ? folder : dirname(folder)
  const system = process.env.SystemRoot || "C:\\Windows"
  return windows
    ? {
        SystemRoot: system,
        WINDIR: system,
        PATH: [folder, root, join(root, "Library", "bin"), join(system, "System32"), system].join(";"),
      }
    : { PATH: `${folder}:/usr/bin:/bin` }
}

function trustedPath(config: Config, path: string) {
  // Uploaded data, artifacts and temporary files cannot supply an executable.
  for (const file of [path, realpathSync(path)]) {
    const managed = ["environments", "python"].some((name) => inside(join(config.workDir, name), file))
    if (!managed && (inside(config.dataDir, file) || inside(config.workDir, file))) {
      throw new UserError("请使用数据、临时目录以外的 Python 解释器。")
    }
  }
}

const identity = [
  "import json, sys, struct",
  "print(json.dumps([sys.implementation.name, struct.calcsize('P'), sys.version.split()[0], sys.prefix, sys.prefix != sys.base_prefix]))",
].join("\n")
const packages = [
  "import json, importlib.metadata as m",
  "print(json.dumps([[p.name, p.version] for p in m.distributions() if p.name and p.version]))",
].join("\n")

/** Only explicitly registered interpreters are run. Discovery never executes a candidate. */
async function inspect(config: Config, path: string, code: string, signal?: AbortSignal): Promise<unknown> {
  try {
    trustedPath(config, path)
    const temp = join(config.workDir, "tmp")
    const child = Bun.spawn({
      cmd: [path, "-I", "-B", "-X", "utf8", "-c", code],
      cwd: temp,
      env: { ...environmentBin(path), HOME: temp, TMPDIR: temp, TMP: temp, TEMP: temp, LC_ALL: "C.UTF-8" },
      signal,
      timeout: 20000,
      windowsHide: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    })
    const [exit, output] = await Promise.all([child.exited, new Response(child.stdout).text()])
    if (exit === 0 && output.length <= 2_000_000) return JSON.parse(output)
  } catch (error) {
    if (error instanceof UserError) throw error
  }
  throw new UserError("无法读取 Python 信息。请核对解释器路径、运行库和执行权限。", 422)
}

export async function describePython(config: Config, input: string, signal?: AbortSignal) {
  const path = interpreter(input)
  if (!path)
    throw new UserError("找不到解释器，请输入运行 BatteryLand 的电脑上 Python 可执行文件或环境目录的绝对路径。", 422)
  const data = await inspect(config, path, identity, signal)
  if (
    !Array.isArray(data) ||
    data[0] !== "cpython" ||
    data[1] !== 8 ||
    typeof data[2] !== "string" ||
    !pythonVersions.some((v) => data[2].startsWith(`${v}.`)) ||
    typeof data[3] !== "string" ||
    !isAbsolute(data[3])
  )
    throw new UserError("当前计算模块需要 64 位 CPython 3.12、3.13 或 3.14。", 422)
  const root = realpathSync(data[3])
  const virtual = data[4] === true && existsSync(join(root, "pyvenv.cfg"))
  const conda = existsSync(join(root, "conda-meta", "history"))
  const kind: PythonEntry["kind"] = virtual ? "venv" : conda ? "conda" : "system"
  const namedConda = conda && basename(dirname(root)).toLowerCase() === "envs" && !existsSync(join(root, "condabin"))
  const writable = inside(root, path) && (virtual || namedConda)
  return { path, python: data[2] as string, root, kind, writable }
}

export async function installedPackages(config: Config, path: string, signal?: AbortSignal) {
  const result = await inspect(config, path, packages, signal)
  if (!Array.isArray(result)) throw new UserError("软件包清单格式不正确。", 422)
  const items = new Map<string, PythonPackage>()
  for (const row of result) {
    if (Array.isArray(row) && typeof row[0] === "string" && typeof row[1] === "string") {
      const key = packageKey(row[0])
      if (!items.has(key)) items.set(key, { name: row[0], version: row[1] })
    }
  }
  return [...items.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** Count python, python3 and python3.x in one environment once. Distinct venvs can share a binary. */
function candidateKey(path: string) {
  try {
    const key = `${dirname(path)}\0${realpathSync(path)}`
    return windows ? key.toLowerCase() : key
  } catch {
    return path
  }
}

export async function discover(config: Config, registered: string[]) {
  const found = new Map<string, PythonCandidate>()
  const hidden = new Set(registered.map(candidateKey))
  const home = homedir()
  function add(input: string | undefined, source: string) {
    if (!input || found.size >= 100) return
    const path = interpreter(input)
    if (!path || (windows && /\\WindowsApps\\/i.test(path))) return
    const key = candidateKey(path)
    if (!hidden.has(key) && !found.has(key)) found.set(key, { path, source })
  }
  async function folders(root: string, source: string) {
    const contents = await readdir(root, { withFileTypes: true }).catch(() => [])
    for (const file of contents.slice(0, 100)) {
      if (file.isDirectory()) add(join(root, file.name), `${source} · ${file.name}`)
    }
  }
  add(process.env.VIRTUAL_ENV, "当前虚拟环境")
  add(process.env.CONDA_PREFIX, "当前 Conda 环境")
  add(resolve(".venv"), "启动目录")
  for (const name of ["reader", "inference", "training", "training-cuda"]) {
    add(join(config.workDir, "environments", name), `原有环境 · ${name}`)
  }
  for (const name of ["python", "python3", ...pythonVersions.map((v) => `python${v}`)]) {
    add(Bun.which(name) ?? undefined, "PATH")
  }
  const conda = await readFile(join(home, ".conda", "environments.txt"), "utf8").catch(() => "")
  for (const root of conda.split(/\r?\n/).slice(0, 100)) if (root.trim()) add(root, `Conda · ${basename(root)}`)
  for (const name of ["miniconda3", "anaconda3", "miniforge3", ".conda"])
    await folders(join(home, name, "envs"), "Conda")
  await folders(join(home, ".virtualenvs"), "venv")
  await folders(join(config.workDir, "python"), "uv")
  await folders(
    process.env.UV_PYTHON_INSTALL_DIR ||
      (windows
        ? join(process.env.APPDATA || home, "uv", "python")
        : join(process.env.XDG_DATA_HOME || join(home, ".local", "share"), "uv", "python")),
    "uv",
  )
  if (windows) await folders(join(process.env.LOCALAPPDATA || home, "Programs", "Python"), "Python")
  return [...found.values()]
}
