import { Drawer, Table, type TableColumnsType } from "antd"
import { count } from "../../ui/format"
import { TechnicalValue } from "../../ui/TechnicalValue"
import { stages } from "../overview/classification"
import { type Cell, quantity, rates, retention } from "./measurements"
import { sohBaseline } from "./soh"

interface Props {
  cells: Cell[]
  current: Cell
  byNumber: boolean
  cursor: number
  onPick: (id: string) => void
  onClose: () => void
}

function describe(cell: Cell, cursor: number, byNumber: boolean) {
  const { metadata, cycles, digest, cached } = cell.preview
  const record = byNumber ? cycles.find((c) => c.number === cursor) : cycles[cursor - 1]
  const missing = cycles.filter((c) => c.dischargeAh === null).length
  const total = cycles.reduce((sum, c) => sum + c.points, 0)
  return {
    原始循环号: record?.number ?? "—",
    放电容量: quantity(record?.dischargeAh, "Ah", 6),
    充电容量: quantity(record?.chargeAh, "Ah", 6),
    SOH: record ? quantity(retention(record, sohBaseline(metadata.nominalAh, cell.baseline)), "%", 2) : "—",
    相对初值: record ? quantity(retention(record, cell.baseline), "%", 2) : "—",
    采样点: record ? count(record.points) : "—",
    电芯编号: metadata.cellId ?? "未记录",
    正极: metadata.cathode ?? "未记录",
    负极: metadata.anode ?? "未记录",
    电解质: metadata.electrolyte ?? "未记录",
    封装: metadata.formFactor ?? "未记录",
    标称容量: quantity(metadata.nominalAh, "Ah"),
    电压下限: quantity(metadata.minVoltageV, "V"),
    电压上限: quantity(metadata.maxVoltageV, "V"),
    充电倍率: rates(metadata.chargeRates),
    放电倍率: rates(metadata.dischargeRates),
    充电协议: cell.preview.audit ? stages(cell.preview.audit.charge) : "未记录",
    放电协议: cell.preview.audit ? stages(cell.preview.audit.discharge) : "未记录",
    "SOC 区间": metadata.socInterval?.map((value) => value ?? "—").join(" – ") ?? "未记录",
    实际循环数: count(cycles.length),
    总采样点: count(total),
    放电缺测: `${count(missing)} 次循环`,
    初始放电容量: quantity(cell.baseline, "Ah", 6),
    EOL: cell.file.cycles === null ? "无有效标签" : `${count(cell.file.cycles)} 次循环`,
    标签文件: cell.file.labelFile ?? "—",
    匹配键: cell.file.labelKey ?? "—",
    文件: `${cell.file.group}/${cell.file.name}`,
    信号缓存: cached ? "已复用" : "本次建立",
    "SHA-256": <TechnicalValue value={digest} />,
  }
}

type Field = keyof ReturnType<typeof describe>

/** Use exact matches in the table. An absent cycle must not borrow a neighboring measurement. */
export function CellDetails({ cells, current, byNumber, cursor, onPick, onClose }: Props) {
  const multiple = cells.length > 1
  const currentValues = describe(current, cursor, byNumber)
  const columns: TableColumnsType<{ field: Field }> = [
    { title: "指标", dataIndex: "field", width: 108, fixed: "start", className: "metric-name" },
    ...cells.map((cell) => {
      const values = cell === current ? currentValues : describe(cell, cursor, byNumber)
      return {
        title: (
          <button
            type="button"
            className="trace-label link"
            title={`定位 ${cell.label}`}
            onClick={() => {
              onPick(cell.file.id)
              onClose()
            }}
          >
            <i style={{ background: cell.color }} />
            {cell.label}
          </button>
        ),
        key: cell.file.id,
        className: multiple && cell === current ? "current-cell" : undefined,
        render: (_: unknown, { field }: { field: Field }) => values[field],
      }
    }),
  ]
  const fields = Object.keys(currentValues) as Field[]
  const width = multiple ? Math.min(1250, 160 + cells.length * 240) : 465
  return (
    <Drawer title={multiple ? "电芯参数对比" : "电芯信息"} size={`min(${width}px,96vw)`} open onClose={onClose}>
      <h2>
        {byNumber ? "循环号" : "记录序号"} {count(cursor)}
      </h2>
      <p className="fine-print">无对应记录或测量值时显示“—”。{multiple && "点击列名可定位电芯。"}</p>
      <Table<{ field: Field }>
        className="cell-comparison"
        size="small"
        pagination={false}
        rowKey="field"
        columns={columns}
        dataSource={fields.map((field) => ({ field }))}
        tableLayout="fixed"
        scroll={{ x: 108 + cells.length * 175, y: "max(230px,calc(100dvh - 270px))" }}
      />
      <p className="fine-print">SOH 优先使用标称容量，缺失时采用首个正放电容量。EOL 来自标签文件。</p>
    </Drawer>
  )
}
