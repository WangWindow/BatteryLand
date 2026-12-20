import type { Database } from "bun:sqlite"
import type { CellProfile } from "../../contracts/compute/signals"
import type { Diagnosis, Difference, Distribution, Domain } from "../../contracts/http/transfer"
import { UserError } from "../errors"
import { trainingSubset, usable } from "./members"
import { sourceModels } from "./transfer"

interface Cell {
  id: string
  digest: string
  material: string
  metadata: string
  temperatureMin: number | null
  temperatureMax: number | null
  eol: number | null
}

function trainingCells(db: Database, split: string, cutoff: number) {
  const cells = db
    .query<Cell, [string]>(`SELECT m.file_id AS id,m.digest,m.cycles AS eol,p.material,p.metadata,
    p.temperature_min AS temperatureMin,p.temperature_max AS temperatureMax FROM split_members a
    JOIN dataset_members m ON a.version_id=m.version_id AND m.file_id=a.file_id
    JOIN cell_profiles p ON p.digest=m.digest WHERE a.split_id=? AND a.role='train'`)
    .all(split)
    .filter((cell) => usable(cell, cutoff))
  if (!cells.length) throw new UserError("所选划分没有可用于诊断的训练电芯。", 422)
  return cells
}

function summarize(cells: Cell[]) {
  const materials = new Map<string, number>()
  const features: Record<string, number[]> = Object.create(null)
  const add = (key: string, value: number | null | undefined) => {
    features[key] ??= []
    if (value != null && Number.isFinite(value)) features[key].push(value)
  }
  for (const cell of cells) {
    const m: CellProfile["metadata"] = JSON.parse(cell.metadata)
    materials.set(cell.material, (materials.get(cell.material) ?? 0) + 1)
    add("额定容量 (Ah)", m.nominalAh)
    add("充电协议最高倍率 (C)", m.chargeRates.length ? Math.max(...m.chargeRates.map(Math.abs)) : null)
    add("放电协议最高倍率 (C)", m.dischargeRates.length ? Math.max(...m.dischargeRates.map(Math.abs)) : null)
    add("电压下限 (V)", m.minVoltageV)
    add("电压上限 (V)", m.maxVoltageV)
    add("记录最低温度 (°C)", cell.temperatureMin)
    add("记录最高温度 (°C)", cell.temperatureMax)
    add("EOL (圈)", cell.eol)
  }
  const domain: Domain = { members: cells.length, materials: Object.fromEntries(materials) }
  return { domain, features }
}

// Compare empirical CDFs after processing ties in both samples. No significance inference.
function distance(a: number[], b: number[]) {
  if (!a.length || !b.length) return null
  let i = 0,
    j = 0,
    largest = 0
  while (i < a.length || j < b.length) {
    const x = Math.min(a[i] ?? Infinity, b[j] ?? Infinity)
    while (i < a.length && (a[i] ?? Infinity) <= x) i++
    while (j < b.length && (b[j] ?? Infinity) <= x) j++
    largest = Math.max(largest, Math.abs(i / a.length - j / b.length))
  }
  return largest
}

export function difference(name: string, a: number[], b: number[]): Difference {
  a.sort((x, y) => x - y)
  b.sort((x, y) => x - y)
  const min = Math.min(a[0] ?? Infinity, b[0] ?? Infinity)
  const max = Math.max(a.at(-1) ?? -Infinity, b.at(-1) ?? -Infinity)
  function describe(values: number[]): Distribution {
    const bins = min === max ? 1 : 16
    const histogram = Array<number>(bins).fill(0)
    for (const value of values) {
      const index = min === max ? 0 : Math.min(bins - 1, Math.floor((bins * (value - min)) / (max - min)))
      histogram[index] = (histogram[index] ?? 0) + 1
    }
    const valid = values.length
    const median = valid ? ((values[(valid - 1) >> 1] ?? 0) + (values[valid >> 1] ?? 0)) / 2 : null
    return { valid, median, low: values[0] ?? null, high: values.at(-1) ?? null, histogram }
  }
  return {
    name,
    source: describe(a),
    target: describe(b),
    distance: distance(a, b),
    bounds: Number.isFinite(min) ? [min, max] : null,
  }
}

export async function diagnose(
  db: Database,
  dataDir: string,
  id: string,
  split: string,
  seed: number,
  size: number,
  cutoff?: number,
): Promise<Diagnosis> {
  const source = (await sourceModels(db, dataDir, id))[0]
  if (!source) throw new UserError("未找到可用的源模型。", 404)
  if (!Number.isInteger(seed) || seed < 0 || seed > 2147483647 || !Number.isInteger(size) || size < 1)
    throw new UserError("请核对训练种子和目标域电芯数。")
  if (!source.config.split_id) throw new UserError("这个源模型没有登记训练时的划分，无法核对源域分布。", 422)
  const window = cutoff ?? source.config.early_cycles
  if (window > source.config.early_cycles) throw new UserError("目标域观察窗口不能超过源模型的输入窗口。", 422)
  const a = summarize(trainingCells(db, source.config.split_id, source.config.early_cycles))
  const cells = trainingCells(db, split, window)
  const subset = trainingSubset(cells, seed, size)
  const b = summarize(cells.filter((c) => subset.has(c.id)))
  const numeric = Object.entries(a.features)
    .map(([key, values]) => difference(key, values, b.features[key] ?? []))
    .sort((a, b) => (b.distance ?? -1) - (a.distance ?? -1))
  return { source: a.domain, target: b.domain, numeric }
}
