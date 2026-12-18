import { constants } from "node:fs"
import { type FileHandle, lstat, realpath, statfs } from "node:fs/promises"
import { isAbsolute, relative, sep } from "node:path"

// Windows has no O_NOFOLLOW or /proc. Verify the open handle against the current directory entry.
export const fileGuards = process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK

export async function matchesFile(file: FileHandle, path: string) {
  if (process.platform === "linux") return (await realpath(`/proc/self/fd/${file.fd}`)) === path
  if ((await realpath(path)) !== path) return false
  const opened = await file.stat({ bigint: true })
  const current = await lstat(path, { bigint: true })
  return current.isFile() && current.dev === opened.dev && current.ino === opened.ino
}

export async function freeBytes(dir: string) {
  const volume = await statfs(dir)
  return volume.bavail * volume.bsize
}

/** Leave room for SQLite, logs and shutdown even when computation shares the same disk. */
export async function availableBytes(dir: string) {
  return Math.max(0, (await freeBytes(dir)) - 256 * 1024 ** 2)
}

/** Compare canonical directory paths without confusing siblings that share a prefix. */
export function overlaps(first: string, second: string) {
  const inside = (a: string, b: string) => {
    const path = relative(a, b)
    return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)
  }
  return inside(first, second) || inside(second, first)
}
