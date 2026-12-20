import type { Protocol } from "../../../contracts/compute/observations"
import type { AnalyzedCell as Cell } from "../../../contracts/http/observations"
import { issueLabels } from "../data/catalog"

export const axes = {
  group: "数据来源",
  material: "正极材料",
  anode: "负极材料",
  form: "电池形态",
  capacity: "标称容量",
  charge: "充电阶段",
  chargeMode: "充电控制",
  discharge: "放电阶段",
  dischargeMode: "放电控制",
  chargeRate: "充电倍率",
  dischargeRate: "放电倍率",
  soc: "SOC 区间",
} as const
export type Axis = keyof typeof axes
const kinds = { rate_in_C: "倍率", current_in_A: "电流", voltage_in_V: "电压", power_in_W: "功率" } as const
const controls = Object.keys(kinds) as (keyof typeof kinds)[]
export const stageUnits = {
  rate_in_C: "C",
  current_in_A: "A",
  voltage_in_V: "V",
  power_in_W: "W",
  time_in_s: "s",
} as const
const units = Object.keys(stageUnits) as (keyof typeof stageUnits)[]
export function stages(list: Protocol) {
  if (list === null) return "格式异常"
  return list.length
    ? list
        .map((stage, i) => {
          const quantities = units.flatMap((k) => (stage[k] === undefined ? [] : [`${stage[k]} ${stageUnits[k]}`]))
          if (stage.start_soc !== undefined || stage.end_soc !== undefined)
            quantities.push(`SOC ${stage.start_soc ?? "?"} → ${stage.end_soc ?? "?"}`)
          return `${i + 1}. ${quantities.join(" · ") || "未提供数值"}`
        })
        .join("  /  ")
    : "未提供"
}

function direction(list: Protocol | undefined) {
  if (list === undefined) return { count: "待补建", control: "待补建" }
  if (list === null) return { count: "格式异常", control: "格式异常" }
  if (!list.length) return { count: "未提供", control: "未提供" }
  const modes = controls.filter((k) => list.some((stage) => stage[k] !== undefined))
  return { count: `${list.length} 阶段`, control: modes.map((k) => kinds[k]).join(" + ") || "控制未知" }
}

export function rates(series: readonly number[]) {
  return series.length ? series.map((c) => `${c}C`).join(" / ") : "倍率未知"
}
// Preserve original values in the manifest, and normalize only known BatteryLife aliases for grouping.
const formLabels = new Map([
  ["cylindrical_18650", "圆柱 18650"],
  ["502030-size li-polymer", "502030 型锂聚合物"],
  ["pouch", "软包"],
  ["prismatic", "方形"],
])
const anodeLabels = new Map([
  ["graphite", "石墨"],
  ["graphite/si", "石墨 / 硅"],
])
function category(raw: string | null, known: Map<string, string>) {
  const name = raw?.trim()
  return name ? (known.get(name.toLowerCase()) ?? name) : "未知"
}

function nominalGroup(n: number | null) {
  if (n == null) return "未提供"
  if (n <= 0) return "其他 / 待核对"
  if (n < 0.5) return "< 0.5 Ah"
  if (n < 1.5) return "[0.5, 1.5) Ah"
  if (n < 3) return "[1.5, 3) Ah"
  if (n < 10) return "[3, 10) Ah"
  return "≥ 10 Ah"
}

function socGroup(values: (number | null)[] | null) {
  const [lo, hi] = values ?? []
  if (!values) return "未提供"
  if (lo == null || hi == null || lo < 0 || lo >= hi || hi > 100) return "区间待核对"
  if (hi > 1) return Number.isInteger(hi) && Number.isInteger(lo) ? "百分制待核对" : "区间待核对"
  return `${[lo, hi].map((v) => Number((v * 100).toFixed(2))).join("–")}%`
}

function chemistry(raw: string) {
  if (raw === "NMC" || /\((?:NMC|NCM)\)$/i.test(raw)) return "NMC / NCM"
  if (/\(NCM\+NCA\)$/i.test(raw)) return "NMC + NCA 混合"
  return raw || "正极未知"
}

export function categories(cell: Cell): Record<Axis, string> {
  const { metadata: m } = cell.review.profile
  const charge = direction(cell.audit?.charge),
    discharge = direction(cell.audit?.discharge)
  return {
    group: cell.group,
    material: chemistry(cell.review.material),
    anode: category(m.anode, anodeLabels),
    form: category(m.formFactor, formLabels),
    capacity: nominalGroup(m.nominalAh),
    charge: charge.count,
    chargeMode: charge.control,
    discharge: discharge.count,
    dischargeMode: discharge.control,
    chargeRate: rates(m.chargeRates),
    dischargeRate: rates(m.dischargeRates),
    soc: socGroup(m.socInterval),
  }
}

function protocolFlags(list: Protocol, action: string) {
  if (!list) return [`${action}协议格式异常`]
  if (!list.length) return [`${action}协议为空`]
  const result: string[] = []
  if (list.some((s) => !controls.some((k) => s[k] !== undefined))) result.push(`${action}阶段缺少数值控制`)
  if (list.some((s) => [s.start_soc, s.end_soc].some((n) => n !== undefined && (n < 0 || n > 1))))
    result.push(`${action}阶段 SOC 越界`)
  return result
}

export const beyondLabel = "EOL 超出实测范围"
export function inspect(cell: Cell) {
  const { metadata, quality } = cell.review.profile
  const flags: string[] = []
  const protocol: string[] = []
  const integrity: string[] = []
  if (cell.cycles == null) flags.push(cell.labelFile || cell.rawLabel !== null ? "EOL 无效" : "缺少 EOL")
  if (cell.conflicting) flags.push("副本标签冲突")
  if (cell.maxCycle != null && (cell.maxLabel ?? cell.cycles ?? 0) > cell.maxCycle) flags.push(beyondLabel)
  if (cell.audit) {
    const { window: w, charge, discharge, socShape } = cell.audit
    const [lo, hi] = metadata.socInterval ?? []
    if (!socShape || lo == null || hi == null || lo < 0 || hi > 1 || lo >= hi) protocol.push("电池 SOC 区间异常")
    protocol.push(...protocolFlags(charge, "充电"), ...protocolFlags(discharge, "放电"))
    if (w.inspected < 100) integrity.push("不足 100 条")
    if (w.invalid) integrity.push("无效循环号")
    if (w.examples.gaps.length) integrity.push("循环编号不连续")
    if (w.present < w.inspected) integrity.push("三信号缺值")
    if (w.aligned < w.present) integrity.push("三信号长度不同")
    if (w.timed < w.aligned) integrity.push("时间序列缺失或不齐")
  } else integrity.push("索引待补建")
  const signal = quality.issues.map((item) => issueLabels[item.rule])
  return { flags, protocol, integrity, signal, all: [...flags, ...protocol, ...integrity, ...signal] }
}

export function classify(cell: Cell) {
  const values = categories(cell)
  const checks = inspect(cell)
  return {
    cell,
    values,
    checks,
    digest: cell.review.digest,
    search: [cell.sourceName, cell.name, cell.review.profile.metadata.cellId, ...Object.values(values), ...checks.all]
      .join(" ")
      .toLowerCase(),
  }
}
export type Row = ReturnType<typeof classify>
export function grouped(rows: Row[], key: (row: Row) => string) {
  const groups = new Map<string, [Row, ...Row[]]>()
  for (const row of rows) {
    const name = key(row)
    const items = groups.get(name)
    if (items) items.push(row)
    else groups.set(name, [row])
  }
  return groups
}

export const cellName = (cell: Cell) => cell.review.profile.metadata.cellId || cell.name.replace(/\.pkl$/i, "")
