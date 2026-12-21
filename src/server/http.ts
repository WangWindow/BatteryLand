import { type Database, SQLiteError } from "bun:sqlite"
import { join } from "node:path"
import { Hono } from "hono"
import { accepts } from "hono/accepts"
import { compress } from "hono/compress"
import { HTTPException } from "hono/http-exception"
import { type ApiError, changedServiceMessage, type Operation } from "../contracts/http/system"
import { componentRoutes } from "./components/routes"
import type { Config } from "./config"
import { datasetRoutes } from "./data/datasetRoutes"
import { type DataServices, dataRoutes } from "./data/routes"
import type { EnvironmentManager } from "./environments/manager"
import { environmentRoutes } from "./environments/routes"
import { EnvironmentError, ExpiredPreview, UserError } from "./errors"
import { experimentRoutes } from "./experiments/routes"
import { guideRoutes } from "./guide"
import { modelRoutes } from "./models/routes"
import { netronRoutes } from "./netron/routes"
import { viewerAsset, viewerPolicy } from "./netron/viewer"
import { activityReader, currentTask, taskStatus } from "./runs/activity"
import { eventHistory } from "./runs/events"
import { dismissHistory, readHistory } from "./runs/history"
import { runRoutes } from "./runs/routes"
import type { Scheduler } from "./runs/scheduler"
import type { ComputeEnvironment } from "./runtime/environments"
import { studyRoutes } from "./studies/routes"

/** 写操作才值得在失败时留痕。 */
function rejected(method: string) {
  return method !== "GET" && method !== "HEAD"
}

/** 日志里的操作类型按请求方法归类，与同一类成功操作放在一起。 */
function operationOf(method: string, target: string): Operation {
  return { action: method === "POST" ? "create" : method === "DELETE" ? "delete" : "update", target }
}

export function createApp(
  config: Config,
  db: Database,
  instance: string,
  services: DataServices & { scheduler: Scheduler; reader: ComputeEnvironment; environments: EnvironmentManager },
) {
  const { logs } = services
  // Stable on a restart, distinct even when a backup of the same database is opened elsewhere.
  const identity = JSON.stringify([instance, config.dataDir, config.workDir, config.version, config.buildId])
  const binding = `workbench/${new Bun.CryptoHasher("sha256").update(identity).digest("hex")}`
  const isWorkbench = (client: string | undefined) => client === binding || client === "workbench"
  const app = new Hono()
  const activity = activityReader(db, config.dataDir, config.workDir)
  app.use("*", async (c, next) => {
    const host = c.req.header("host")?.toLowerCase() ?? ""
    const local = /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(host)
    const authority = local ? host.replace(/:80$/, "") : host.replace(/^([^:]+):443$/, "$1")
    const expected = local ? `http://${authority}` : `https://${authority}`
    const origin = c.req.header("origin")
    const viewer = c.req.method === "GET" && viewerAsset(c.req.path)
    const sandbox = viewer && origin === "null"
    if (!local && !config.proxy?.accepts(authority)) {
      throw new UserError(config.proxy ? "访问域名或端口未获允许。" : "请从启动时显示的本机地址访问。", 403)
    }
    const protocol = c.req.header("X-Forwarded-Proto")
    if (!local && protocol !== undefined && protocol.toLowerCase() !== "https") {
      throw new UserError("请通过 HTTPS 访问工作台。", 403)
    }
    if (origin !== undefined && !sandbox && origin !== expected) {
      throw new UserError("访问来源与工作台地址不一致，请检查代理是否保留了原始 Host。", 403)
    }
    // The sandbox loads the verified viewer's static modules without credentials.
    // A proxy can rewrite Host to localhost, so both entry points require a login.
    if (config.proxy && (!sandbox || c.req.path.endsWith(".html"))) await config.proxy.authenticate(c, next)
    else await next()
    if (sandbox) c.header("Access-Control-Allow-Origin", "null")
    c.header("X-Content-Type-Options", "nosniff")
    c.header("Referrer-Policy", "no-referrer")
    c.header(
      "Content-Security-Policy",
      viewer
        ? viewerPolicy(expected)
        : c.req.path === "/api/guide/image"
          ? "default-src 'none'; sandbox; style-src 'unsafe-inline'"
          : [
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

  app.use("*", async (c, next) => {
    const client = c.req.header("X-BatteryLand")
    if (client?.startsWith("workbench/") && client !== binding) {
      c.header("Cache-Control", "no-store")
      return c.json({ message: changedServiceMessage, code: "instance_changed" } satisfies ApiError, 409)
    }
    if (c.req.path === "/api/library") c.header("X-BatteryLand", binding)
    if (!["GET", "HEAD"].includes(c.req.method) && !isWorkbench(client)) {
      throw new UserError("请通过工作台提交操作。", 403)
    }
    await next()
  })
  app.use("*", compress())
  app.route("/api/tools/netron", netronRoutes(config.workDir, logs))
  app.route("/api/guide", guideRoutes(config.docsDir))
  app.get("/health", (c) => c.json({ status: "ok", version: config.version, buildId: config.buildId }))
  app.get("/api/activity/history", (c) => c.json(readHistory(db, c.req.query("group"), c.req.query("offset"))))
  app.delete("/api/activity/history", (c) => {
    const result = dismissHistory(db, c.req.query("group"), c.req.query("key"))
    logs.write("operation", "info", `从调度列表清理 ${result.count} 个已结束的任务。运行记录和产物已保留。`, {
      action: "clear",
      target: "调度历史",
    })
    return c.json(result)
  })
  app.get("/api/activity/status", (c) =>
    c.json({ ...taskStatus(db), installation: services.environments.latestOperation }),
  )
  app.get("/api/activity/current", (c) => c.json(currentTask(db)))
  app.get("/api/activity", async (c) => {
    const [summary, devices] = await Promise.all([activity(), services.scheduler.devices.details()])
    const { queue } = services.scheduler
    for (const task of summary.pending) task.device = queue.assigned(task)
    return c.json({ ...summary, ...devices, parallelism: queue.parallelism })
  })
  app.get("/api/logs/events", (c) => c.json(eventHistory(db, c.req.query())))
  app.get("/api/logs/history", async (c) => c.json(await logs.history()))
  app.get("/api/logs", (c) => c.json(logs.recent()))
  app.route("/api/environments", environmentRoutes(services.environments))
  app.route("/api/datasets", datasetRoutes(db, logs))
  app.route("/api/studies", studyRoutes(db, services.scheduler, logs))
  app.route("/api/components", componentRoutes(db, services.reader, logs, config.buildId))
  app.route("/api", modelRoutes(db, config.dataDir, services.scheduler, logs, services.environments.training))
  const archive: { runId?: string } = {}
  app.route("/api", runRoutes(db, config, services, archive, isWorkbench))
  app.route("/api", experimentRoutes(db, config.dataDir, services.scheduler, logs, archive))
  app.route("/api", dataRoutes(db, instance, config, services))

  app.get("/", () => new Response(Bun.file(join(config.clientDir, "index.html"))))
  app.get("/assets/:file", async (c) => {
    const name = c.req.param("file")
    if (!/^[\w-]+[\w.-]*\.(js|css|svg|woff2?|ttf|png|webp|gif|jpe?g)$/.test(name)) return c.notFound()
    const path = join(config.clientDir, "assets", name)
    const file = Bun.file(path)
    if (!(await file.exists())) return c.notFound()
    const encoding = accepts(c, {
      header: "Accept-Encoding",
      supports: ["br", "gzip", "deflate", "identity"],
      default: "identity",
      match: (available) => {
        const quality = (key: string) => available.find((a) => a.type.toLowerCase() === key)?.q ?? 0
        const br = quality("br")
        return br > 0 && br >= Math.max(quality("gzip"), quality("deflate"), quality("identity")) ? "br" : "identity"
      },
    })
    if (encoding === "br") {
      const compressed = Bun.file(`${path}.br`)
      if (await compressed.exists())
        return new Response(compressed, {
          headers: { "Content-Type": file.type, "Content-Encoding": "br", Vary: "Accept-Encoding" },
        })
    }
    return new Response(file)
  })
  app.notFound((c) => {
    const { method, path } = c.req
    // 读取不到是正常现象；写操作找不到接口说明路由或客户端出了问题
    if (rejected(method))
      logs.write("operation", "warn", `${method} ${path} 未完成（404）：没有对应的接口。`, operationOf(method, path))
    return c.json({ message: "未找到请求的资源。" } satisfies ApiError, 404)
  })
  app.onError((error, c) => {
    const { method, path } = c.req
    if (error instanceof HTTPException && error.status === 401) {
      const response = error.getResponse()
      response.headers.set("Cache-Control", "no-store")
      return response
    }
    if (error.name === "AbortError" && c.req.raw.signal.aborted) return new Response(null, { status: 499 })
    if (error instanceof UserError) {
      // 被拒绝的写操作记一条：排查“为什么没成功”时先看这里。读取失败和预览过期是正常现象，不记
      if (rejected(method) && !(error instanceof ExpiredPreview))
        logs.write(
          "operation",
          "warn",
          `${method} ${path} 未完成（${error.status}）：${error.message}`,
          operationOf(method, path),
        )
      return c.json(
        {
          message: error.message,
          code:
            error instanceof ExpiredPreview
              ? "preview_expired"
              : error instanceof EnvironmentError
                ? "environment_required"
                : undefined,
          purpose: error instanceof EnvironmentError ? error.purpose : undefined,
        } satisfies ApiError,
        error.status,
      )
    }
    if (error instanceof SQLiteError) {
      const message =
        error.code === "SQLITE_FULL" ? "持久目录所在磁盘空间不足。" : "索引数据库操作失败，请检查持久目录。"
      logs.write("system", "error", `${method} ${path}：${message}（${error.code}）`)
      console.error(error)
      return c.json({ message } satisfies ApiError, 500)
    }
    logs.write("system", "error", `${method} ${path}：服务发生内部错误（${error.name}），请检查终端输出。`)
    console.error(error)
    return c.json({ message: "请求未完成，请查看服务日志。" } satisfies ApiError, 500)
  })
  return app
}
