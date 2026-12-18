import type { Database } from "bun:sqlite"
import { statSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { availableParallelism, cpus, freemem, loadavg, totalmem } from "node:os"
import type { Task } from "../../contracts/http/system"
import { freeBytes } from "../storage/paths"

export const queueOrder = "createdAt,number,kind,id"

const activeTasks = `FROM scheduled_tasks WHERE finishedAt IS NULL
       AND state IN ('queued','preparing','training','evaluating','stopping')
       ORDER BY state='queued',${queueOrder}`

export function currentTask(db: Database) {
  return db
    .query<Task & { count: number; queued: number }, []>(`SELECT *, count(*) OVER () AS count,
    sum(state='queued') OVER () AS queued ${activeTasks} LIMIT 1`)
    .get()
}

export function taskStatus(db: Database) {
  const failures = db
    .query<Task, []>("SELECT * FROM scheduled_tasks WHERE state='failed' ORDER BY finishedAt DESC LIMIT 12")
    .all()
  return { current: currentTask(db), failures }
}

export async function memoryAvailable() {
  if (process.platform !== "linux") return freemem()
  try {
    const data = await readFile("/proc/meminfo", "utf8")
    const matched = /^MemAvailable:\s+(\d+) kB$/m.exec(data)
    if (matched) return Number(matched[1]) * 1024
  } catch {
    // Some containers do not expose procfs.
  }
  return freemem()
}

export function systemLoad() {
  return process.platform === "win32" ? null : (loadavg()[0] ?? null)
}

function cpuCounters() {
  try {
    // Bun reads per-core counters lazily. A restricted system may deny only this part of the snapshot.
    return cpus().map(({ model, times }) => ({ model, times }))
  } catch {
    return []
  }
}

/** Sample deltas only while a client is watching. A stale sample cannot describe current load. */
function cpuReader() {
  let previous: ReturnType<typeof cpuCounters> = []
  let sampledAt = 0
  let usage: (number | null)[] = []
  return () => {
    const now = performance.now()
    if (!sampledAt || now - sampledAt >= 500) {
      const current = cpuCounters()
      usage = current.map(({ times }, i) => {
        const last = previous[i]?.times
        if (!last || now - sampledAt > 15000) return null
        const total = Object.values(times).reduce((a, b) => a + b, 0) - Object.values(last).reduce((a, b) => a + b, 0)
        if (total <= 0) return null
        return Math.min(100, Math.max(0, Math.round(1000 * (1 - (times.idle - last.idle) / total)) / 10))
      })
      sampledAt = now
      previous = current
    }
    const known = usage.filter((value) => value !== null)
    return {
      cpuModel: previous[0]?.model || process.env.PROCESSOR_IDENTIFIER || "未知处理器",
      logicalCpus: previous.length || availableParallelism(),
      coreUsage: usage,
      cpuUsage: known.length ? Math.round((known.reduce((sum, n) => sum + n, 0) * 10) / known.length) / 10 : null,
    }
  }
}

/** This view is sampled on demand. Never keep a resource monitor running behind a closed panel. */
export function activityReader(db: Database, dir: string, workDir: string) {
  const cpu = cpuReader()
  const sharedVolume = workDir === dir || statSync(dir).dev === statSync(workDir).dev
  const pending = db.query<Task, []>(`SELECT * ${activeTasks}`)
  const recent = db.query<Task, []>(
    "SELECT * FROM task_history WHERE kind!='inspection' ORDER BY finishedAt DESC LIMIT 20",
  )
  return async () => {
    const [available, disk, workDisk] = await Promise.all([
      memoryAvailable(),
      freeBytes(dir).catch(() => null),
      sharedVolume ? undefined : freeBytes(workDir).catch(() => null),
    ])
    return {
      at: Date.now(),
      ...cpu(),
      load: systemLoad(),
      total: totalmem(),
      available,
      dataDir: dir,
      workDir,
      sharedVolume,
      disk,
      workDisk: workDir === dir ? undefined : sharedVolume ? disk : workDisk,
      serverRss: process.memoryUsage().rss,
      pending: pending.all(),
      recent: recent.all(),
    }
  }
}
