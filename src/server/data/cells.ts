import type { Database } from "bun:sqlite"
import { constants } from "node:fs"
import { type FileHandle, open, realpath } from "node:fs/promises"
import { join } from "node:path"
import { maxPklBytes } from "../../contracts/http/uploads"
import { UserError } from "../errors"
import { fileGuards, matchesFile } from "../storage/paths"
import { fileId } from "./scan"

interface FileRef {
  id: string
  path: string
  group: string
  name: string
}

async function contentHash(file: FileHandle, bytes: number, inlineLimit: number, signal?: AbortSignal) {
  const hash = new Bun.CryptoHasher("sha256")
  const inline = bytes <= inlineLimit ? Buffer.allocUnsafe(bytes) : undefined
  const buffer = inline ?? Buffer.allocUnsafe(Math.min(bytes, 1024 ** 2))
  let offset = 0
  while (offset < bytes) {
    signal?.throwIfAborted()
    const start = inline ? offset : 0
    const { bytesRead } = await file.read(buffer, start, Math.min(bytes - offset, buffer.length), offset)
    if (!bytesRead) throw new UserError("读取期间文件长度已变化，请刷新索引。", 409)
    hash.update(buffer.subarray(start, start + bytesRead))
    offset += bytesRead
  }
  return { digest: hash.digest("hex"), inline }
}

async function openSource({ path, group, name }: FileRef) {
  const target = join(path, group, name)
  if ((await realpath(target)) !== target) throw new UserError("源文件位置已变化，请刷新索引。", 409)
  const fd = await open(target, constants.O_RDONLY | fileGuards)
  try {
    // Check the actual open descriptor as well, in case the directory changed during lookup.
    if (!(await matchesFile(fd, target))) throw new UserError("源文件已被替换，请刷新索引。", 409)
    return fd
  } catch (error) {
    await fd.close()
    throw error
  }
}

export function readableError(error: unknown) {
  if (error instanceof UserError) return error
  switch ((error as NodeJS.ErrnoException).code) {
    case "EACCES":
    case "EPERM":
      return new UserError("读取被拒绝，请检查数据源和存储目录的权限。", 403)
    case "ENOSPC":
    case "EDQUOT":
      return new UserError("磁盘空间不足，请在任务面板核对持久目录和计算目录的可用空间。", 507)
    case "ENOTDIR":
    case "ENOENT":
    case "ESTALE":
    case "ELOOP":
      return new UserError("源文件或缓存不可用，请检查挂载并刷新索引。", 409)
    default:
      return new UserError("读取失败，请检查数据源、读取环境和磁盘状态。", 503)
  }
}

export function lookup(db: Database, sourceId: string, id: string) {
  const file = db
    .query<FileRef, [string, string]>(`
      SELECT f.id, s.path, f.group_name AS "group", f.name FROM files f
      JOIN sources s ON s.id=f.source_id WHERE f.source_id=? AND f.id=?`)
    .get(sourceId, id)
  if (!file) throw new UserError("文件索引已变化，请刷新后重新打开。", 409)
  return file
}

/** Keep the file open through hashing and computation. Never trust a path from the browser. */
export async function readCell<T>(
  db: Database,
  sourceId: string,
  id: string,
  consume: (fd: number, digest: string, bytes: number, inline?: Buffer) => Promise<T>,
  signal?: AbortSignal,
  inlineLimit = 0,
) {
  const file = lookup(db, sourceId, id)
  const fd = await openSource(file)
  try {
    const info = await fd.stat({ bigint: true })
    if (!info.isFile() || fileId(sourceId, file.group, file.name, info) !== id) {
      throw new UserError("文件已变化，请刷新索引后重新选择。", 409)
    }
    if (!info.size || info.size > BigInt(maxPklBytes)) {
      throw new UserError("仅支持非空且不超过 512 MiB 的单个 PKL 文件。", 413)
    }
    const { digest, inline } = await contentHash(fd, Number(info.size), inlineLimit, signal)
    const result = await consume(fd.fd, digest, Number(info.size), inline)
    const after = await fd.stat({ bigint: true })
    if (info.ctimeNs !== after.ctimeNs || fileId(sourceId, file.group, file.name, after) !== id) {
      throw new UserError("源文件在读取期间已变化，请刷新索引。", 409)
    }
    lookup(db, sourceId, id)
    return { result, digest }
  } finally {
    await fd.close()
  }
}
