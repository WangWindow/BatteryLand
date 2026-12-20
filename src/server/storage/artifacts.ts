import { lstat, realpath } from "node:fs/promises"
import { join } from "node:path"
import { UserError } from "../errors"

const broken = () => new UserError("文件丢失或与记录不符，请核对持久目录和备份。", 409)

export function runDirectory(dataDir: string, id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new UserError("运行编号无效。")
  return join(dataDir, "runs", id)
}

/** 目录里的一个普通文件：不能是链接，空文件和超过 2 GiB 的文件不算产物。 */
export async function inspect<T extends string>(dir: string, name: T): Promise<{ name: T; bytes: number }>
export async function inspect<T extends string>(
  dir: string,
  name: T,
  options: { digest: true },
): Promise<{ name: T; bytes: number; digest: string }>
export async function inspect<T extends string>(
  dir: string,
  name: T,
  options: { digest?: boolean } = {},
): Promise<{ name: T; bytes: number; digest?: string }> {
  const path = join(dir, name)
  const info = await lstat(path)
  if (!info.isFile() || info.size <= 0 || info.size > 2 * 1024 ** 3 || (await realpath(path)) !== path) throw broken()
  if (!options.digest) return { name, bytes: info.size }
  const hash = new Bun.CryptoHasher("sha256")
  for await (const bytes of Bun.file(path).stream()) hash.update(bytes)
  return { name, bytes: info.size, digest: hash.digest("hex") }
}

/** 文件仍在原位且大小与记录一致；记录里带有摘要时一并核对。 */
export async function checkedFile(dir: string, item: { name: string; bytes: number; digest?: string }) {
  try {
    const file = await inspect(dir, item.name)
    if (file.bytes !== item.bytes) throw broken()
    const path = join(dir, item.name)
    if (item.digest !== undefined) {
      const hash = new Bun.CryptoHasher("sha256")
      for await (const bytes of Bun.file(path).stream()) hash.update(bytes)
      if (hash.digest("hex") !== item.digest) throw broken()
    }
    return Bun.file(path)
  } catch {
    throw broken()
  }
}

export function attachment(name: string) {
  const encoded = encodeURIComponent(name.replace(/\p{Cs}/gu, "_")).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16)}`,
  )
  return `attachment; filename*=UTF-8''${encoded}`
}

/** A preview reads at most 4 MiB, even if the log has grown since it was listed. */
export function artifactResponse(file: Bun.BunFile, name: string, preview: boolean) {
  const headers = new Headers({ "Content-Type": "application/octet-stream" })
  if (preview) {
    const limit = 4 * 1024 * 1024
    headers.set("X-Preview-Truncated", file.size > limit ? "1" : "0")
    return new Response(file.slice(0, limit), { headers })
  }
  headers.set("Content-Disposition", attachment(name))
  return new Response(file, { headers })
}
