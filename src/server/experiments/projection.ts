import type { Database } from "bun:sqlite"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { Difference, Projection, TransferConfig } from "../../contracts/http/transfer"
import { UserError } from "../errors"
import { difference } from "./domains"
import { type InputCell, inputCell, partitionRows, trainingSubset, usable } from "./members"
import { resolveSource } from "./transfer"

export const projectionVersion = "batteryland.domains.v4"

export async function projectionInputs(db: Database, dataDir: string, config: TransferConfig, size: number) {
  const { source, weight } = await resolveSource(db, dataDir, config)
  // At most 128 MiB across both domains and 512 independent cells per side.
  const limit = Math.min(512, Math.floor((64 * 1024 ** 2) / (config.early_cycles * 3 * config.points_per_cycle * 4)))
  function cohort(versionId: string, splitId: string, cutoff: number, count?: number) {
    const available = partitionRows(db, versionId, splitId, "train").filter((row) => usable(row, cutoff))
    if (!available.length)
      throw new UserError(`${count === undefined ? "源域" : "目标域"}没有满足观察窗口和寿命标签要求的训练电芯。`, 422)
    if (count !== undefined && (count > available.length || (!config.target_train_sizes && count !== available.length)))
      throw new UserError(`目标域有 ${available.length} 块可用训练电芯，请刷新迁移分析后重新选择数量。`, 422)
    const chosen = trainingSubset(available, config.seed, Math.min(limit, count ?? available.length))
    return available.filter((m) => chosen.has(m.id)).map((m) => inputCell(config, m))
  }
  if (!source.config.dataset_version_id || !source.config.split_id)
    throw new UserError("模型特征诊断需要可追溯的训练运行。", 422)
  const a = cohort(source.config.dataset_version_id, source.config.split_id, source.config.early_cycles)
  const b = cohort(config.dataset_version_id, config.split_id, config.early_cycles, size)
  return { weight, architecture: source.config, cells: [...a, ...b], sourceCount: a.length }
}

interface Output {
  early: Record<string, number[]>
  hidden: number[][]
  coordinates: number[][]
  explained: [number, number]
}
const labels: Record<string, string> = {
  charge_rate: "平均充电倍率 (C)",
  discharge_rate: "平均放电倍率 (C)",
  voltage: "平均归一化放电电压",
  capacity: "末条相对放电容量",
  capacity_change: "相对放电容量变化",
  voltage_change: "归一化放电电压变化",
}
export async function loadProjection(
  dir: string,
  config: TransferConfig,
  size: number,
  cells: InputCell[],
  n: number,
): Promise<Projection> {
  const data: Output = JSON.parse(await readFile(join(dir, "projection.json"), "utf8"))
  const invalid = () => new UserError("特征诊断结果与输入不一致。", 409)
  const valid = (row: number[], length: number) =>
    Array.isArray(row) && row.length === length && row.every(Number.isFinite)
  if (
    !valid(data.explained, 2) ||
    !Array.isArray(data.coordinates) ||
    data.coordinates.length !== cells.length ||
    data.hidden.length !== config.width
  )
    throw invalid()
  const coordinates = cells.map(({ id, name }, index) => {
    const point = data.coordinates[index]
    if (!point || !valid(point, 2) || point[0] === undefined || point[1] === undefined) throw invalid()
    return { id, name, domain: index < n ? ("source" as const) : ("target" as const), x: point[0], y: point[1] }
  })
  function compare(label: string, v: number[]) {
    if (!valid(v, cells.length)) throw invalid()
    return difference(label, v.slice(0, n), v.slice(n))
  }
  const sort = (a: Difference, b: Difference) => (b.distance ?? -1) - (a.distance ?? -1)
  const early = Object.entries(data.early)
    .map(([k, v]) => compare(labels[k] ?? k, v))
    .sort(sort)
  const embedding = data.hidden
    .map((v, i) => compare(`特征 ${i + 1}`, v))
    .sort(sort)
    .slice(0, 8)
  return {
    coordinates,
    early,
    embedding,
    explained: data.explained,
    sourceCount: n,
    targetCount: cells.length - n,
    digest: config.source_sha256,
    split: config.split_id,
    seed: config.seed,
    size,
    cycles: config.early_cycles,
    points: config.points_per_cycle,
    version: projectionVersion,
  }
}
