import { transferSeeds } from "../../../contracts/compute/transfer"
import type { SeriesEntry } from "../../../contracts/http/runs"
import type { TransferConfig, TransferMethod } from "../../../contracts/http/transfer"

type Method = Exclude<TransferMethod, "direct">
type Value = number | null

interface Estimate {
  mean: Value
  sampleSD: Value
  available: number
}

interface Observation {
  size: number
  fraction: number
  run?: SeriesEntry
  seeds: number[]
  validation: Estimate
  test: Estimate
  gain: Estimate
}

export interface LearningCurve {
  method: Method
  samples: Observation[]
  reached: Observation | null
}

/** Compare only complete sets of the requested seeds. Never impute a missing trial or a spread for n=1. */
function estimate(values: Value[]): Estimate {
  const valid = values.filter((v) => v !== null)
  const available = valid.length
  if (!available || available !== values.length) return { mean: null, sampleSD: null, available }
  const mean = valid.reduce((sum, v) => sum + v, 0) / available
  const sampleSD =
    available > 1 ? Math.sqrt(valid.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (available - 1)) : null
  return { mean, sampleSD, available }
}

export function baselineKey(row: SeriesEntry) {
  return `${row.trial?.seed ?? ""}/${row.trial?.trainCount}`
}

/** Never interpolate a sample requirement or select a strategy using the held-out set. */
export function learningCurves(
  config: TransferConfig,
  rows: SeriesEntry[],
  pool: number,
  target: number | null,
  selectedSeed?: number,
): LearningCurve[] {
  const sizes = [...config.target_train_sizes].sort((a, b) => a - b)
  const seeds = selectedSeed === undefined ? transferSeeds(config) : [selectedSeed]
  const methods: Method[] = ["scratch", ...config.transfer_strategies]
  const byTrial = new Map(
    rows.map((r) => [`${r.trial?.method}/${r.trial?.seed ?? config.seed}/${r.trial?.trainCount}`, r]),
  )
  const find = (method: Method, seed: number, n: number) => byTrial.get(`${method}/${seed}/${n}`)
  return methods.map((method) => {
    const samples = sizes.map((size) => {
      const runs = seeds.map((seed) => find(method, seed, size))
      const validation = estimate(runs.map((r) => (r?.state === "succeeded" ? r.validation : null)))
      const test = estimate(runs.map((r) => r?.metrics?.mae ?? null))
      const gain = estimate(
        seeds.map((seed, index) => {
          const other = find("scratch", seed, size)
          const run = runs[index]
          return method !== "scratch" && run?.metrics && other?.metrics && run.testKey === other.testKey
            ? other.metrics.mae - run.metrics.mae
            : null
        }),
      )
      return {
        size,
        seeds,
        run: runs.length === 1 ? runs[0] : undefined,
        fraction: size / pool,
        validation,
        test,
        gain,
      }
    })
    const reached =
      target === null ? null : (samples.find((r) => r.validation.mean !== null && r.validation.mean <= target) ?? null)
    return { method, samples, reached }
  })
}

export function curveSummary(curves: LearningCurve[]) {
  return curves.map(({ method, samples, reached }) => ({
    method,
    observedMin: reached?.size ?? null,
    samples: samples.map(({ run, validation, test, gain, ...item }) => ({
      ...item,
      id: run?.id,
      state: run?.state,
      validation: validation.mean,
      test: test.mean,
      gain: gain.mean,
      sampleSD: { validation: validation.sampleSD, test: test.sampleSD, gain: gain.sampleSD },
      observed: { validation: validation.available, test: test.available, gain: gain.available },
    })),
  }))
}
