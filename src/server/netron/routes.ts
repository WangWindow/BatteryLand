import { lstat, readFile, rename, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Hono } from "hono"
import type { NetronStatus } from "../../contracts/http/netron"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"
import { serveViewer } from "./viewer"

// Pin the browser resources and the adapter together. The wheel is only read as an archive.
const version = "9.4.1"
const filename = `netron-${version}-py3-none-any.whl`
const bytes = 3784945
const digest = "44da71342c4deada4a59a603432103955b6a975e8ed2abb4464af3ad058baecc"
const url = `https://files.pythonhosted.org/packages/2c/2a/78cbd10432255f7cfd5573262bc13cbca88331e58595a0cd36d3fa756bcc/${filename}`

function valid(body: Uint8Array) {
  return body.byteLength === bytes && new Bun.CryptoHasher("sha256").update(body).digest("hex") === digest
}

async function download() {
  try {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) })
    if (!response.ok || Number(response.headers.get("content-length")) !== bytes) throw new Error()
    return await response.bytes()
  } catch {
    throw new UserError(`无法从 PyPI 下载 Netron，请检查网络或离线导入 ${filename}。`, 503)
  }
}

export function netronRoutes(workDir: string, logs: SystemLog) {
  const app = new Hono()
  const path = join(workDir, "netron.whl")
  let busy = false
  let release: ReturnType<typeof setTimeout> | undefined
  let cache: { stamp: string; body: Uint8Array | null; assets?: Promise<Map<string, File>> } | undefined

  async function current() {
    const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    if (!stat) {
      cache = undefined
      return
    }
    if (!stat.isFile()) throw new UserError("计算目录的 netron.whl 必须是普通文件。", 409)
    const stamp = `${stat.ino}/${stat.ctimeMs}/${stat.mtimeMs}/${stat.size}`
    if (cache?.stamp === stamp) return cache
    const body = stat.size === bytes ? await readFile(path) : null
    cache = { stamp, body: body && valid(body) ? body : null }
    return cache
  }

  async function status(): Promise<NetronStatus> {
    const existing = await current()
    return { version, filename, bytes, installed: !!existing?.body, damaged: existing?.body === null }
  }
  app.get("/", async (c) => c.json(await status()))
  app.get("/viewer/:name", async (c) => {
    const pack = await current()
    if (!pack?.body) throw new UserError("请先在环境中安装 Netron。", 404)
    // Release the decompressed viewer after a preview session goes idle.
    clearTimeout(release)
    release = setTimeout(() => {
      cache = undefined
    }, 120_000)
    release.unref()
    pack.assets ??= new Bun.Archive(pack.body).files("netron/*")
    return serveViewer(await pack.assets, c.req.param("name"))
  })
  app.on(["PUT", "POST", "DELETE"], "/", async (c) => {
    if (busy) throw new UserError("正在更改 Netron，请稍后重试。", 409)
    busy = true
    try {
      const existing = await current()
      if (c.req.method === "DELETE") {
        if (existing) {
          await unlink(path)
          logs.write("operation", "info", `已卸载 Netron ${version}。`, { action: "delete", target: "Netron" })
        }
      } else if (!existing?.body) {
        const offline = c.req.method === "PUT"
        if (offline && Number(c.req.header("content-length")) !== bytes)
          throw new UserError(`请选择完整的 ${filename}。`, 422)
        const body = offline ? new Uint8Array(await c.req.arrayBuffer()) : await download()
        if (!valid(body)) throw new UserError(`安装包校验失败，请使用 PyPI 发布的 ${filename}。`, 422)
        const tmp = join(workDir, `.netron-${crypto.randomUUID()}.tmp`)
        try {
          await writeFile(tmp, body, { flag: "wx", mode: 0o600 })
          await rename(tmp, path)
        } finally {
          await unlink(tmp).catch(() => {})
        }
        logs.write("operation", "info", `已${offline ? "离线导入" : "安装"} Netron ${version}。`, {
          action: offline ? "import" : "create",
          target: "Netron",
        })
      }
      cache = undefined
      return c.json(await status())
    } finally {
      busy = false
    }
  })
  return app
}
