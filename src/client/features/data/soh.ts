import type { Point } from "../../charts/curves/LinePlot"

export const sohThreshold = 80

export function sohBaseline(nominal: number | null | undefined, first: number | null | undefined) {
  return nominal != null && nominal > 0 ? nominal : first
}

/** Display only. Fit a slope against cycle numbers, anchored at the last measurement. */
export function projectSoh(points: Point[], eol: number | null) {
  const last = points.at(-1)
  if (!last || last[1] === null || last[1] <= sohThreshold || (eol !== null && eol <= last[0])) return
  const valid = points.filter((p): p is [number, number] => p[1] !== null && p[1] > 0)
  if (valid.length < 5 || valid.some(([, y]) => y <= sohThreshold)) return
  const recent = valid.slice(-Math.max(5, Math.ceil(valid.length / 5)))
  const meanX = recent.reduce((sum, [x]) => sum + x, 0) / recent.length
  const meanY = recent.reduce((sum, [, y]) => sum + y, 0) / recent.length
  let xy = 0
  let xx = 0
  for (const [x, y] of recent) {
    xy += (x - meanX) * (y - meanY)
    xx += (x - meanX) ** 2
  }
  if (xx <= 0 || xy >= 0) return
  const cycle = last[0] + ((sohThreshold - last[1]) * xx) / xy
  if (cycle <= last[0] || !Number.isSafeInteger(Math.ceil(cycle))) return
  return cycle
}
