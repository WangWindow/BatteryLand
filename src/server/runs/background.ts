import { availableParallelism } from "node:os"
import { memoryAvailable, systemLoad } from "./activity"

const MiB = 1024 ** 2

interface Capacity {
  slots: number
  running: number
  draining: boolean
  interactive: boolean
}

interface Allocation<T> {
  workers: number
  reason: string | null
  active: T[]
}

function estimate(bytes: number) {
  // PKLs expand into many small objects. Each process also has an independent address-space limit.
  return Math.min(6 * 1024 * MiB, 192 * MiB + bytes * 16)
}

/** Schedule one interruptible background batch. SQLite jobs have priority at file boundaries. */
export class BackgroundPool {
  private occupied = 0
  private active = false
  constructor(
    private readonly capacity: () => Capacity,
    private readonly drained: () => void,
  ) {}

  get busy() {
    return this.occupied > 0
  }

  private share(free: number) {
    const { slots, running, draining, interactive } = this.capacity()
    if (draining) return { workers: 0, reason: "正在为排队任务让出资源" }
    if (running >= slots) return { workers: 0, reason: "等待计算任务释放资源" }
    if (interactive) return { workers: 0, reason: "优先打开电芯曲线" }
    const cores = availableParallelism()
    const spare = Math.max(1, cores - Math.ceil(systemLoad() ?? 0))
    // Bound concurrent disk seeks. Foreground tasks use two compute threads each.
    const cpu = Math.max(1, Math.min(cores - running * 2, spare))
    const share = Math.ceil((8 * (slots - running)) / slots)
    if (free < 512 * MiB && running) return { workers: 0, reason: "等待可用内存" }
    return { workers: Math.min(share, cpu), reason: null }
  }

  async run<T extends { bytes: number }>(
    items: T[],
    stop: AbortSignal,
    perform: (item: T) => Promise<void>,
    report: (allocation: Allocation<T>) => void,
    paused: () => boolean = () => false,
  ) {
    if (this.active) throw new Error("A background batch is already active")
    this.active = true
    const pending = new Map<T, Promise<void>>()
    let cursor = 0
    let reserved = 0
    let failed: unknown
    let nextSample = 0
    let free = 0
    try {
      while (!stop.aborted && !failed && cursor < items.length) {
        if (Date.now() >= nextSample) {
          free = await memoryAvailable()
          nextSample = Date.now() + 1000
        }
        if (stop.aborted || failed) break
        const allocation = paused()
          ? { workers: 0, reason: pending.size ? "暂停中，正在等待已领取的文件" : "已暂停" }
          : this.share(free)
        const workers = Math.min(items.length - cursor + pending.size, allocation.workers)
        const budget = Math.max(0, free * 0.6 - 512 * MiB)
        let allowed = workers
        while (pending.size < workers) {
          const item = items[cursor]
          if (!item) break
          const memory = estimate(item.bytes)
          if (pending.size && reserved + memory > budget) {
            allowed = pending.size
            break
          }
          reserved += memory
          cursor++
          this.occupied++
          const task = perform(item)
            .catch((error) => {
              failed ??= error
            })
            .finally(() => {
              pending.delete(item)
              reserved -= memory
              this.occupied--
              if (!this.busy) this.drained()
            })
          pending.set(item, task)
        }
        report({ workers: allowed, reason: allocation.reason, active: [...pending.keys()] })
        if (pending.size) await Promise.race(pending.values())
        else await Bun.sleep(250)
      }
    } finally {
      // Do not release the batch lock while a worker can still publish results.
      while (pending.size) {
        report({ workers: pending.size, reason: null, active: [...pending.keys()] })
        await Promise.race(pending.values())
      }
      report({ workers: 0, reason: null, active: [] })
      this.active = false
    }
    if (failed) throw failed
  }
}
