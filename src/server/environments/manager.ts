import { rmSync } from "node:fs"
import { rm } from "node:fs/promises"
import { join, relative } from "node:path"
import {
  type AssignEnvironment,
  type ChangePackages,
  type CreateEnvironment,
  type EnvironmentCatalog,
  type EnvironmentOperation,
  type ImportEnvironment,
  type Purpose,
  purposeNames,
  purposes,
} from "../../contracts/http/environments"
import type { LogChunk } from "../../contracts/http/runs"
import type { Config } from "../config"
import { EnvironmentError, UserError } from "../errors"
import type { SystemLog } from "../logs"
import { readLog } from "../runs/experiment"
import { DeviceInventory } from "../runtime/devices"
import { ComputeEnvironment } from "../runtime/environments"
import { describePython, discover, installedPackages } from "./interpreters"
import { OperationLog } from "./operationLog"
import { newId, type RegisteredPython, RegistryStore } from "./registry"
import { checkTorchOptions, type InstallContext, PackageInstaller } from "./uv"

/** One host owns the selected interpreters. Package changes are serialized across browser tabs. */
export class EnvironmentManager {
  private readonly store: RegistryStore
  private readonly installer: PackageInstaller
  private readonly logDirectory: string
  private operation: EnvironmentOperation | null = null
  private running?: { stop: AbortController; done: Promise<void> }
  private closing = false
  private readonly reads = new Map<string, number>()
  readonly devices = new DeviceInventory()
  readonly reader: ComputeEnvironment
  readonly training: ComputeEnvironment
  guard?: (uses: Purpose[]) => void

  constructor(
    private readonly config: Config,
    private readonly logs: SystemLog,
  ) {
    this.store = new RegistryStore(config.workDir)
    this.installer = new PackageInstaller(config)
    this.logDirectory = join(config.workDir, "environments", "operations")
    // 操作记录只在内存里，上一次运行留下的输出已经没有对应的操作
    try {
      rmSync(this.logDirectory, { recursive: true, force: true })
    } catch {
      // 计算目录不可写时操作日志也写不进去，不影响其他功能
    }
    this.reader = new ComputeEnvironment(config, logs, this, "reader")
    this.training = new ComputeEnvironment(config, logs, this, "training")
    if (this.store.issue) logs.write("compute", "warn", this.store.issue)
  }

  catalog(): EnvironmentCatalog {
    if (this.store.issue) throw new UserError(this.store.issue, 503)
    const entries = this.store.entries.map((entry) => {
      const { name, python, id, path, kind, writable } = entry
      return { name, python, id, path, kind, writable, ...this.store.access(entry) }
    })
    return {
      entries,
      windows: process.platform === "win32",
      canInstall: !!this.installer.tool,
      selected: this.store.selected,
      recommendations: this.installer.recommendations,
      operation: this.operation,
    }
  }

  get latestOperation() {
    return this.operation
  }

  /** 最近一次操作的输出，按字节游标续读。 */
  async operationLog(id: string, cursor: number): Promise<LogChunk> {
    if (!/^[a-f0-9]{32}$/.test(id)) throw new UserError("未找到这次操作的输出。", 404)
    return readLog(this.logDirectory, cursor, `${id}.log`)
  }

  get recommendations() {
    return this.installer.recommendations
  }

  discover() {
    return discover(
      this.config,
      this.store.entries.map((entry) => entry.path),
    )
  }

  current(purpose: Purpose) {
    const id = this.store.selected[purpose]
    return id ? this.store.find(id) : null
  }

  available(entry: RegisteredPython) {
    return this.store.access(entry).available
  }

  updating(id: string) {
    return !!this.running && this.operation?.environment === id
  }

  require(purpose: Purpose) {
    const entry = this.current(purpose)
    const title = `环境 → ${purposeNames[purpose]}`
    if (!entry) throw new EnvironmentError(purpose, `请先在“${title}”选择 Python 解释器或创建推荐环境。`, 409)
    if (this.updating(entry.id)) throw new EnvironmentError(purpose, "该 Python 环境正在更新，请等待操作完成。", 409)
    if (!this.available(entry))
      throw new EnvironmentError(purpose, `解释器不存在或路径已改变，请在“${title}”重新选择。`, 409)
    return entry
  }

  private editable() {
    if (this.closing) throw new UserError("服务正在关闭。", 503)
    if (this.store.issue) throw new UserError(this.store.issue, 503)
    if (this.running) throw new UserError("正在修改 Python 环境，请等待或取消当前操作。", 409)
  }

  private invalidate(uses: Purpose[]) {
    if (!uses.length) return
    if (uses.some((key) => this[key].busy)) throw new UserError("此环境正在使用中，请稍后重试。", 409)
    this.guard?.(uses)
    for (const key of uses) this[key].invalidate()
  }

  assign({ purpose, id }: AssignEnvironment) {
    this.editable()
    this.select(purpose, id)
  }

  private select(purpose: Purpose, id: string | null) {
    if (id !== null && !this.available(this.store.find(id))) throw new UserError("找不到对应的 Python 解释器。", 409)
    this.invalidate([purpose])
    this.store.assign(purpose, id)
    this.logs.write("operation", "info", purposeNames[purpose] + (id ? "已切换 Python 环境。" : "已解除环境关联。"))
  }

  async register(input: ImportEnvironment, signal: AbortSignal) {
    this.editable()
    const entry = await describePython(this.config, input.path, signal)
    signal.throwIfAborted()
    this.editable()
    const id = newId()
    this.store.add({ ...entry, name: this.store.name(input.name), id })
    this.logs.write("operation", "info", `已登记本机 Python ${entry.python} 解释器。`)
    return id
  }

  rename(id: string, value: string) {
    this.editable()
    this.store.rename(id, value)
    this.logs.write("operation", "info", "已更新 Python 环境名称。")
  }

  async remove(id: string, deleteFiles: boolean) {
    this.editable()
    if (this.reads.has(id)) throw new UserError("正在读取软件包，请稍后重试。", 409)
    await this.store.remove(id, deleteFiles)
    this.logs.write(
      "operation",
      "info",
      deleteFiles ? "已删除本机创建的 Python 环境。" : "已取消登记，保留原环境文件。",
    )
  }

  async packages(id: string, signal: AbortSignal) {
    const entry = this.store.find(id)
    if (this.updating(id)) throw new UserError("正在更新环境，请稍后读取软件包列表。", 409)
    if (!this.available(entry)) throw new UserError("解释器已不可用，请核对安装路径。", 409)
    this.reads.set(id, (this.reads.get(id) ?? 0) + 1)
    try {
      return await installedPackages(this.config, entry.path, signal)
    } finally {
      const left = (this.reads.get(id) ?? 1) - 1
      if (left) this.reads.set(id, left)
      else this.reads.delete(id)
    }
  }

  create(input: CreateEnvironment) {
    this.editable()
    const name = this.store.name(input.name)
    const id = newId()
    const purpose = input.purpose
    checkTorchOptions(purpose, input.cuda, input.torch)
    if (purpose === "training" && !input.cuda) throw new UserError("请指定 PyTorch 的 CUDA 构建。")
    return this.start(
      id,
      `创建环境 · ${name}`,
      async (context) => {
        const root = this.store.reserve(id)
        let entry: RegisteredPython
        try {
          await this.installer.create(root, input, context)
          const info = await describePython(this.config, root, context.signal)
          if (!info.writable || info.kind !== "venv" || relative(info.root, root))
            throw new UserError("新环境路径或类型不符。", 409)
          context.signal.throwIfAborted()
          this.store.markOwned(root, id)
          entry = { ...info, kind: "managed", id, name }
          this.store.add(entry)
        } catch (error) {
          await rm(root, { recursive: true, force: true, maxRetries: 2 })
          throw error
        }
        if (!purpose) return "已创建空白环境，可安装软件包或为功能选择解释器。"
        // On a download failure retain the named environment so the user can install just the missing packages.
        await this.installer.change(
          entry.path,
          [],
          { action: "recommend", purpose, cuda: input.cuda, torch: input.torch },
          context,
        )
        context.signal.throwIfAborted()
        this.select(purpose, id)
        return `已安装推荐依赖并用于${purposeNames[purpose]}。可立即检查运行环境。`
      },
      purpose,
    )
  }

  change(id: string, input: ChangePackages) {
    this.editable()
    const entry = this.store.find(id)
    if (!entry.writable) throw new UserError("此解释器只读。请创建虚拟环境，或在原环境管理器中修改。", 409)
    if (!this.available(entry)) throw new UserError("找不到对应的 Python 解释器。", 409)
    if (this.reads.has(id)) throw new UserError("正在读取软件包，请稍后重试。", 409)
    this.invalidate(purposes.filter((key) => this.store.selected[key] === id))
    const action =
      input.action === "recommend"
        ? `安装${purposeNames[input.purpose]}推荐依赖`
        : `${({ install: "安装", upgrade: "更新", uninstall: "卸载" } as const)[input.action]} ${input.name}`
    return this.start(
      id,
      `${action} · ${entry.name}`,
      async (context) => {
        const actual = await describePython(this.config, entry.path, context.signal)
        if (!actual.writable || relative(actual.root, entry.root) || relative(actual.path, entry.path))
          throw new UserError("解释器已变化，请重新登记环境。", 409)
        const current = await installedPackages(this.config, entry.path, context.signal)
        await this.installer.change(entry.path, current, input, context)
        return "软件包操作已完成。下次使用时会重新检查环境。"
      },
      input.action === "recommend" ? input.purpose : undefined,
    )
  }

  private start(
    environment: string,
    title: string,
    run: (context: InstallContext) => Promise<string>,
    purpose?: Purpose,
  ) {
    if (!this.installer.tool) throw new UserError("未找到 uv，可登记已有解释器。源码启动时请先安装 uv。", 503)
    const operation: EnvironmentOperation = {
      id: newId(),
      environment,
      purpose,
      title,
      state: "running",
      startedAt: Date.now(),
      finishedAt: null,
      detail: "正在核对解释器…",
    }
    this.operation = operation
    // 最后一行写完才更新状态：读到“已结束”的页面拿得到完整输出
    const log = new OperationLog(this.logDirectory, operation.id)
    try {
      log.open()
    } catch {
      // 写不了日志时操作照常进行，只是看不到输出
    }
    const stop = new AbortController()
    const context: InstallContext = {
      signal: stop.signal,
      // 进度说明只显示在横幅上；控制台里是 uv 的原始输出和最后的结果
      report: (message) => {
        if (!stop.signal.aborted) operation.detail = message
      },
      log: (line) => log.write(line),
    }
    this.logs.write("compute", "info", `${title}。`)
    const done = Promise.resolve()
      .then(() => run(context))
      .then(
        (message) => {
          log.write(message)
          log.close()
          operation.state = "succeeded"
          operation.detail = message
        },
        (error) => {
          operation.detail = stop.signal.aborted
            ? "已取消。请刷新软件包清单，已完成的更改会保留。"
            : error instanceof UserError
              ? error.message
              : "环境操作失败，请检查磁盘、解释器与目录权限。"
          log.write(operation.detail)
          log.close()
          operation.state = stop.signal.aborted ? "cancelled" : "failed"
        },
      )
      .finally(() => {
        log.close()
        operation.finishedAt = Date.now()
        this.logs.write("compute", operation.state === "succeeded" ? "info" : "warn", `${title}。${operation.detail}`)
        this.running = undefined
      })
    this.running = { stop, done }
    return operation
  }

  cancel(id: string) {
    if (!this.running || this.operation?.id !== id) throw new UserError("操作已结束，请刷新环境列表。", 409)
    this.operation.state = "cancelling"
    this.operation.detail = "正在停止安装…"
    this.running.stop.abort()
  }

  async close() {
    this.closing = true
    this.running?.stop.abort()
    await this.running?.done
  }
}
