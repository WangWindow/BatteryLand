import type { Database } from "bun:sqlite"
import { availableParallelism } from "node:os"
import type { Device } from "../../contracts/http/devices"
import type { Task } from "../../contracts/http/system"
import { UserError } from "../errors"
import type { SystemLog } from "../logs"
import type { Card, DeviceInventory } from "../runtime/devices"
import { memoryAvailable, queueOrder, systemLoad } from "./activity"
import { BackgroundPool } from "./background"

export interface Active {
  stop: AbortController
  card?: Card
  done: Promise<void>
}

type Handler = (job: Task, active: Active) => Promise<void>

/** SQLite holds pending work. Only the in-flight devices and cancellation handles live here. */
export class ComputeQueue {
  private readonly active = new Map<string, Active>()
  readonly background: BackgroundPool
  private draining = false
  private limit: number
  private stopped = false

  constructor(
    private readonly db: Database,
    private readonly logs: SystemLog,
    private readonly devices: DeviceInventory,
    private readonly handle: Handler,
    private readonly interactive: () => boolean,
  ) {
    this.background = new BackgroundPool(
      () => {
        this.requireOpen()
        return { slots: this.limit, running: this.active.size, draining: this.draining, interactive: interactive() }
      },
      () => {
        if (this.draining) this.wake()
      },
    )
    this.limit = db.query<{ parallelism: number }, []>("SELECT parallelism FROM instance").get()?.parallelism ?? 1
  }

  /** Divide CPU and memory among scheduled jobs. Never preempt a file already being read. */
  async readers(next: { bytes: number }[]) {
    if (this.interactive()) return 1
    const cores = Math.max(1, availableParallelism() - Math.ceil(systemLoad() ?? 0))
    const jobs = Math.max(1, this.active.size)
    const cap = Math.max(1, Math.min(4, next.length, Math.floor(cores / jobs)))
    let budget = ((await memoryAvailable()) * 0.55) / jobs
    let count = 0
    for (const file of next.slice(0, cap)) {
      budget -= Math.min(6 * 1024 ** 3, 192 * 1024 ** 2 + file.bytes * 16)
      if (budget < 0) break
      count++
    }
    return Math.max(1, count)
  }

  /** PyTorch loaders keep their processes for a full epoch. Reserve capacity for other configured slots. */
  async loaderWorkers() {
    if (this.interactive()) return 0
    const jobs = Math.max(this.limit, this.active.size)
    const cores = availableParallelism() - Math.ceil(systemLoad() ?? 0)
    const cpu = Math.floor(cores / jobs) - 2
    // A worker imports PyTorch and may receive its own copy of the dataset on Windows.
    const memory = Math.floor((await memoryAvailable()) / (jobs * 1024 ** 3)) - 1
    return Math.max(0, Math.min(4, cpu, memory))
  }

  get parallelism() {
    return this.limit
  }

  configure(parallelism: number) {
    this.requireOpen()
    if (this.limit === parallelism) return
    this.db.run("UPDATE instance SET parallelism=?", [parallelism])
    this.limit = parallelism
    this.logs.write("operation", "info", `最大并行任务数调整为 ${parallelism}。`, {
      action: "update",
      target: "并行任务上限",
    })
    this.wake()
  }

  requireOpen() {
    if (this.stopped) throw new UserError("计算队列已停止，请检查服务状态。", 503)
  }

  private reserved(): Device[] {
    return [...this.active.values()].flatMap<Device>(({ card }) => (card ? [`cuda:${card.info.index}`] : []))
  }

  assigned(task: Task): Device {
    const card = this.active.get(task.id)?.card
    return card ? `cuda:${card.info.index}` : task.device
  }

  running(id: string) {
    return this.active.has(id)
  }

  cancel(id: string) {
    this.active.get(id)?.stop.abort(new Error("cancelled"))
  }

  wake() {
    if (this.stopped) return
    try {
      this.dispatch()
    } catch (error) {
      this.fail(error)
    }
  }

  private fail(error: unknown) {
    this.stopped = true
    console.error(error)
    this.logs.write("compute", "error", "队列状态读写失败，请核对数据盘和数据库后重启。")
  }

  private dispatch() {
    this.draining = false
    const next = this.db.query<Task, [string]>(
      `SELECT * FROM scheduled_tasks WHERE state='queued' AND device NOT IN (SELECT value FROM json_each(?))
       ORDER BY ${queueOrder} LIMIT 1`,
    )
    while (!this.stopped && this.active.size < this.limit) {
      const reserved = this.reserved()
      const available = this.devices.available(reserved)
      // A busy GPU leaves automatic jobs queued. CPU jobs, including exports, can still proceed.
      if (!available.length) reserved.push("auto")
      const job = next.get(JSON.stringify(reserved))
      if (!job || this.active.has(job.id)) return
      if (this.background.busy && this.active.size + 1 >= this.limit) {
        this.draining = true
        return
      }
      const card = job.device === "auto" ? available[0] : available.find((c) => `cuda:${c.info.index}` === job.device)
      const active: Active = { card, stop: new AbortController(), done: Promise.resolve() }
      this.active.set(job.id, active)
      // Each handler marks its SQLite row as preparing before its first await.
      active.done = this.handle(job, active)
        .catch((error) => this.fail(error))
        .finally(() => {
          this.active.delete(job.id)
          this.wake()
        })
    }
  }

  async close() {
    this.stopped = true
    const tasks = [...this.active.values()]
    for (const task of tasks) task.stop.abort()
    await Promise.allSettled(tasks.map((task) => task.done))
  }
}
