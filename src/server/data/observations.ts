import type { Database } from "bun:sqlite"
import type { Audit, Trajectory } from "../../contracts/compute/observations"
import type { CellCurve, TrajectoryRequest } from "../../contracts/http/observations"
import { UserError } from "../errors"

// Retain extrema in recording order and a break for every bucket with gaps.
function sample({ numbers, capacities }: Trajectory): Trajectory {
  if (numbers.length <= 300) return { numbers, capacities }
  const indices = new Set<number>([0, numbers.length - 1])
  const step = Math.ceil(numbers.length / 96)
  for (let start = 0; start < numbers.length; start += step) {
    let low = Infinity,
      high = -Infinity,
      lowIndex = -1,
      highIndex = -1,
      missing = -1
    for (let i = start; i < Math.min(start + step, numbers.length); i++) {
      const value = capacities[i]
      if (value == null || value < 0 || numbers[i] == null) {
        missing = i
        continue
      }
      if (value < low) {
        low = value
        lowIndex = i
      }
      if (value > high) {
        high = value
        highIndex = i
      }
    }
    for (const i of [lowIndex, highIndex, missing]) if (i >= 0) indices.add(i)
  }
  const ordered = [...indices].sort((a, b) => a - b)
  return { numbers: ordered.map((i) => numbers[i] ?? null), capacities: ordered.map((i) => capacities[i] ?? null) }
}

export function saveObservations(db: Database, digest: string, audit: Audit, trajectory: Trajectory, cycles: number) {
  const { numbers, capacities } = trajectory
  const head = audit.window
  if (
    numbers.length !== cycles ||
    capacities.length !== cycles ||
    head.inspected !== Math.min(100, cycles) ||
    head.timed > head.aligned ||
    head.aligned > head.present ||
    head.present > head.inspected
  ) {
    throw new UserError("逐圈核验与容量记录不一致。", 422)
  }
  let maxCycle: number | null = null,
    firstAh: number | null = null,
    validPoints = 0
  for (let i = 0; i < cycles; i++) {
    const number = numbers[i],
      value = capacities[i]
    if (number != null && (maxCycle === null || number > maxCycle)) maxCycle = number
    if (value != null && value > 0) {
      firstAh ??= value
      if (number != null) validPoints++
    }
  }
  db.run(
    `INSERT INTO cell_observations(digest,audit,max_cycle,first_ah,valid_points,sample,trajectory)
    VALUES (?,?,?,?,?,?,?) ON CONFLICT(digest) DO NOTHING`,
    [
      digest,
      JSON.stringify(audit),
      maxCycle,
      firstAh,
      validPoints,
      JSON.stringify(sample(trajectory)),
      JSON.stringify(trajectory),
    ],
  )
}

/** Overview fetches only bounded samples. Detailed reads are explicitly requested per cell. */
export function trajectories(db: Database, { digests, full }: TrajectoryRequest): CellCurve[] {
  if (full && digests.length !== 1) throw new UserError("逐圈容量应按电池读取。")
  const rows = db
    .query<{ digest: string; nominalAh: number | null; firstAh: number | null; payload: string }, [string]>(`
    SELECT digest,p.nominal_ah AS nominalAh,o.first_ah AS firstAh,${full ? "trajectory" : "sample"} AS payload
    FROM cell_observations o JOIN cell_profiles p USING(digest)
    WHERE digest IN (SELECT value FROM json_each(?))
      AND EXISTS(SELECT 1 FROM file_reviews r WHERE r.digest=o.digest)`)
    .all(JSON.stringify(digests))
  return rows.map(({ payload, ...cell }) => ({ ...cell, ...JSON.parse(payload) }))
}
