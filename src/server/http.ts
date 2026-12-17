import { type Database, SQLiteError } from "bun:sqlite"
import { join } from "node:path"
import { Hono } from "hono"
import { compress } from "hono/compress"
import type { ApiError } from "../contracts/http/system"
import type { Config } from "./config"
import { dataRoutes } from "./data/routes"
import { UserError } from "./errors"
import type { SystemLog } from "./logs"

export function createApp(config: Config, db: Database, instance: string, logs: SystemLog) {
  const app = new Hono()
  app.use("*", async (c, next) => {
    const host = c.req.header("host")
    const origin = c.req.header("origin")
    if (!host || !/^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(host) || (origin && origin !== `http://${host}`)) {
      throw new UserError("请从启动时显示的本机地址访问。", 403)
    }
    if (!["GET", "HEAD"].includes(c.req.method) && c.req.header("x-batteryland") !== "workbench") {
      throw new UserError("请通过工作台操作数据源。", 403)
    }
    await next()
    c.header("X-Content-Type-Options", "nosniff")
    c.header("Referrer-Policy", "no-referrer")
    c.header(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
        "object-src 'none'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        "worker-src 'self' blob:",
        "connect-src 'self'",
      ].join("; "),
    )
    c.header(
      "Cache-Control",
      c.req.path.startsWith("/assets/") && c.res.ok ? "public, max-age=31536000, immutable" : "no-store",
    )
  })

  app.use("*", compress())
  app.get("/health", (c) => c.json({ status: "ok", version: config.version }))
  app.get("/api/logs", (c) => c.json(logs.recent()))
  app.route("/api", dataRoutes(db, instance, config, logs))

  app.get("/", () => new Response(Bun.file(join(config.clientDir, "index.html"))))
  app.get("/assets/:file", async (c) => {
    const name = c.req.param("file")
    if (!/^[\w-]+[\w.-]*\.(js|css|svg|woff2?|ttf|png)$/.test(name)) return c.notFound()
    const file = Bun.file(join(config.clientDir, "assets", name))
    return (await file.exists()) ? new Response(file) : c.notFound()
  })
  app.notFound((c) => c.json({ message: "未找到请求的资源。" } satisfies ApiError, 404))
  app.onError((error, c) => {
    if (error instanceof UserError) return c.json({ message: error.message } satisfies ApiError, error.status)
    if (error instanceof SQLiteError) {
      const message =
        error.code === "SQLITE_FULL" ? "持久目录所在磁盘空间不足。" : "索引数据库操作失败，请检查持久目录。"
      logs.write("system", "error", `${message}（${error.code}）`)
      console.error(error)
      return c.json({ message } satisfies ApiError, 500)
    }
    logs.write("system", "error", `服务发生内部错误（${error.name}），请检查终端输出。`)
    console.error(error)
    return c.json({ message: "请求未完成，请查看服务日志。" } satisfies ApiError, 500)
  })
  return app
}
