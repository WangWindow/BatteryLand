import { constants } from "node:fs"
import { copyFile, lstat, realpath } from "node:fs/promises"
import { join } from "node:path"
import { type ModelFile, modelFiles } from "../../contracts/http/models"
import { type ArtifactName, artifactNames } from "../../contracts/http/runs"
import { UserError } from "../errors"
import { availableBytes } from "./paths"

const names = new Set<string>([...artifactNames, ...modelFiles])
// checkpoint 是平台运行的权重目录，只能由平台任务读取，不作为单个文件下载
type Key = ArtifactName | ModelFile | "checkpoint"
const broken = () => new UserError("产物丢失或校验失败，请核对持久目录和备份。", 409)

export function weightDirectory(dataDir: string, id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new UserError("权重编号无效。")
  return join(dataDir, "weights", id)
}

export function runDirectory(dataDir: string, id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new UserError("运行编号无效。")
  return join(dataDir, "runs", id)
}

async function artifact(dir: string, name: Key) {
  if (!names.has(name)) throw broken()
  const path = join(dir, name)
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size <= 0 || stat.size > 128 * 1024 ** 2 || (await realpath(path)) !== path) throw broken()
  return { path, bytes: stat.size }
}

/** Staging and the permanent store may be on different file systems. Publish by name only. */
export async function storeArtifact(work: string, dir: string, name: Key) {
  const { path, bytes } = await artifact(work, name)
  if ((await availableBytes(dir)) < bytes)
    throw new UserError(`无法写入 ${name}，目标磁盘空间不足，请在任务面板核对剩余容量。`, 507)
  await copyFile(path, join(dir, name), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
}

export async function inspect<T extends Key>(dir: string, name: T) {
  const { path, bytes: size } = await artifact(dir, name)
  const hash = new Bun.CryptoHasher("sha256")
  for await (const bytes of Bun.file(path).stream()) hash.update(bytes)
  return { name, digest: hash.digest("hex"), bytes: size }
}

export async function checkedFile(dir: string, item: { name: Key; digest: string; bytes: number }) {
  try {
    const info = await inspect(dir, item.name)
    if (info.bytes !== item.bytes || info.digest !== item.digest) throw broken()
    return Bun.file(join(dir, item.name))
  } catch {
    throw broken()
  }
}
