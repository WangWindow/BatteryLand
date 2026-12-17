import { join } from "node:path"
import { loadConfig } from "./config"
import { createApp } from "./http"
import { SystemLog } from "./logs"
import { openStorage } from "./storage/db"

function start() {
  process.umask(0o077)
  const config = loadConfig()
  const storage = openStorage(join(config.dataDir, "state"))
  try {
    const logs = new SystemLog(config.dataDir)
    const app = createApp(config, storage.db, storage.instance, logs)
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: config.port,
      development: false,
      maxRequestBodySize: 16 * 1024,
      idleTimeout: 120,
      fetch: app.fetch,
    })
    logs.write("system", "info", `BatteryLand ${config.version} 已启动，端口 ${server.port}。`)
    console.log(`\nBatteryLand ${config.version}   http://127.0.0.1:${server.port}/`)
    console.log(`持久目录  ${config.dataDir}\n按 Ctrl+C 停止服务。\n`)

    let closing = false
    const shutdown = async () => {
      if (closing) return
      closing = true
      await server.stop()
      logs.write("system", "info", "服务已停止。")
      storage.close()
      console.log("BatteryLand 已停止。")
    }
    process.on("SIGTERM", shutdown)
    process.on("SIGINT", shutdown)
  } catch (error) {
    storage.close()
    throw error
  }
}

try {
  start()
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(
    "BatteryLand 启动失败。",
    (error as NodeJS.ErrnoException).code === "EADDRINUSE"
      ? "端口已被占用。可使用 BATTERYLAND_PORT=0 ./scripts/run.sh 自动选择可用端口。"
      : message,
  )
  process.exitCode = 1
}
