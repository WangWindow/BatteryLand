/** Queue buckets shown above the 任务队列 table; cleanup only offers finished and abnormal. */
export type QueueBucket = "running" | "waiting" | "finished" | "abnormal"

export type QueueCounts = Record<QueueBucket, number>

/**
 * Live jobs (including paused, which can be resumed) stay in "running"; the
 * clear endpoint only touches finished (succeeded) and abnormal states, so
 * running and waiting jobs can never be swept by mistake.
 */
const bucketOfState: Record<string, QueueBucket> = {
  queued: "waiting",
  starting: "running",
  running: "running",
  stopping: "running",
  pausing: "running",
  paused: "running",
  succeeded: "finished",
  failed: "abnormal",
  needs_reconciliation: "abnormal",
  stopped: "abnormal",
  cancelled: "abnormal",
}

/** Group scheduler jobs into the four buckets; unknown states are ignored. */
export function queueCounts(jobs: { state: string }[]): QueueCounts {
  const counts: QueueCounts = { running: 0, waiting: 0, finished: 0, abnormal: 0 }
  for (const job of jobs) {
    const bucket = bucketOfState[job.state]
    if (bucket) counts[bucket] += 1
  }
  return counts
}
