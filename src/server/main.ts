import { join } from "node:path"
import { uploadChunkBytes } from "../contracts/http/uploads"
import { loadPlatform } from "./components/builtins"
import { loadConfig } from "./config"
import { Inspections } from "./data/inspections"
import { Signals } from "./data/signals"
import { Sources } from "./data/sources"
import { Uploads } from "./data/uploads"
import { EnvironmentManager } from "./environments/manager"
import { UserError } from "./errors"
import { createApp } from "./http"
import { maxInputBytes } from "./input"
import { SystemLog } from "./logs"
import { Scheduler } from "./runs/scheduler"
import { openStorage } from "./storage/db"
import { retryRemovals } from "./storage/removal"
import { reconcileUploads } from "./storage/uploads"

function openBrowser(url: string) {
  const system = join(process.env.SystemRoot || "C:\\Windows", "System32")
  const warn = () => console.warn(`未能打开默认浏览器，请手动访问 ${url}`)
  try {
    const child = Bun.spawn({
      cmd: [join(system, "rundll32.exe"), "url.dll,FileProtocolHandler", url],
      windowsHide: true,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    })
    void child.exited.then((code) => {
      if (code !== 0) warn()
    }, warn)
    child.unref()
  } catch {
    warn()
  }
}

async function start() {
  if (process.platform !== "win32") process.umask(0o077)
  const config = loadConfig()
  // Reserve the endpoint before migrating state or interrupting previous jobs.
  let app: ReturnType<typeof createApp> | undefined
  const requests = new Set<Promise<Response>>()
  const listen = (port: number) =>
    Bun.serve({
      hostname: "127.0.0.1",
      port,
      development: false,
      reusePort: false,
      maxRequestBodySize: Math.max(maxInputBytes, uploadChunkBytes),
      idleTimeout: 120,
      fetch(request, server) {
        if (!app)
          return new Response("BatteryLand 正在启动。", {
            status: 503,
            headers: { "Cache-Control": "no-store", "Retry-After": "1" },
          })
        // Environment provisioning and full file verification can exceed the idle timeout.
        if (request.method === "POST" && /\/(preview|prepare|verify)$/.test(new URL(request.url).pathname)) {
          server.timeout(request, 0)
        }
        const response = Promise.resolve(app.fetch(request))
        requests.add(response)
        return response.finally(() => requests.delete(response))
      },
    })
  let server: ReturnType<typeof listen>
  try {
    server = listen(config.port)
  } catch (error) {
    // Keep the usual browser origin when possible and respect an explicitly reserved port.
    if (
      process.platform !== "win32" ||
      process.env.BATTERYLAND_PORT ||
      process.env.BATTERYLAND_BACKEND_PORT ||
      (error as NodeJS.ErrnoException).code !== "EADDRINUSE"
    )
      throw error
    server = listen(0)
  }
  let opened: ReturnType<typeof openStorage> | undefined
  try {
    const storage = openStorage(join(config.dataDir, "state"))
    opened = storage
    loadPlatform(storage.db, config)
    const logs = new SystemLog(config.dataDir)
    await reconcileUploads(config.dataDir, storage.db, logs)
    const sources = new Sources(storage.db, config.dataDir, config.workDir, logs)
    const uploads = new Uploads(storage.db, config.dataDir, logs, sources)
    const environments = new EnvironmentManager(config, logs)
    const { reader } = environments
    const signals = new Signals(config, storage.db, logs, reader)
    const scheduler = new Scheduler(config, storage.db, logs, signals, environments)
    const inspections = new Inspections(storage.db, signals, logs, scheduler.queue.background)
    environments.guard = (uses) => {
      scheduler.guardEnvironments(uses)
      if (uses.includes("reader")) {
        const job = inspections.status()
        if (job && !job.finishedAt) throw new UserError("正在建立分析索引，请先停止任务或等待完成。", 409)
        signals.releaseReader()
      }
    }
    await scheduler.open()
    await retryRemovals(storage.db, config.dataDir, logs)
    app = createApp(config, storage.db, storage.instance, {
      logs,
      signals,
      reader,
      inspections,
      sources,
      uploads,
      scheduler,
      environments,
    })
    logs.write("system", "info", `BatteryLand ${config.version} (${config.buildId}) 已启动，端口 ${server.port}。`)
    const url = `http://127.0.0.1:${server.port}/`
    console.log(`\nBatteryLand ${config.version} (${config.buildId})   ${url}`)
    config.proxy?.announce()
    console.log(`持久目录  ${config.dataDir}`)
    if (config.workDir !== config.dataDir) console.log(`计算目录  ${config.workDir}`)
    console.log("按 Ctrl+C 停止服务。\n")

    const stopHttp = async () => {
      // A partial upload can otherwise hold the service open indefinitely. A closed
      // socket does not imply the handler has finished its filesystem or DB work.
      const force = setTimeout(() => void server.stop(true), 1000)
      try {
        await server.stop()
      } finally {
        clearTimeout(force)
        await Promise.allSettled(requests)
      }
    }
    let closing = false
    const shutdown = async () => {
      if (closing) return
      closing = true
      app = undefined
      try {
        const drained = await Promise.allSettled([
          stopHttp(),
          environments.close(),
          inspections.close(),
          scheduler.close(),
          signals.close(),
        ])
        await uploads.close()
        const failed = drained.find((item) => item.status === "rejected")
        if (failed) throw failed.reason
        logs.write("system", "info", "服务已停止。")
        console.log("BatteryLand 已停止。")
      } catch (error) {
        logs.write("system", "error", "服务停止时未能完整保存状态，请核对持久目录。")
        console.error("BatteryLand 关闭异常。", error)
        process.exitCode = 1
      } finally {
        storage.close()
      }
    }
    process.on("SIGTERM", shutdown)
    process.on("SIGINT", shutdown)
    if (
      process.platform === "win32" &&
      config.distribution !== "source" &&
      process.env.BATTERYLAND_OPEN_BROWSER !== "0"
    )
      openBrowser(url)

    // Hardware discovery must not delay the workbench URL or initialize Python.
    void scheduler.devices.status().then(({ issue }) => {
      if (closing || !issue) return
      const notice = `${issue} PyTorch 任务需要 CUDA，数据管理仍可使用。`
      console.warn(notice)
      logs.write("system", "warn", notice)
    })
  } catch (error) {
    await server.stop(true)
    opened?.close()
    throw error
  }
}

try {
  await start()
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(
    "BatteryLand 启动失败。",
    (error as NodeJS.ErrnoException).code === "EADDRINUSE"
      ? "端口已被占用。将 BATTERYLAND_PORT 设为 0 后重启可自动选择可用端口。"
      : message,
  )
  process.exitCode = 1
  if (process.platform === "win32" && process.stdin.isTTY) {
    const { createInterface } = await import("node:readline/promises")
    const terminal = createInterface(process.stdin, process.stdout)
    await terminal.question("按 Enter 键退出。").finally(() => terminal.close())
  }
}
