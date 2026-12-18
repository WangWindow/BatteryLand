import { Button, Dropdown, Select, Table } from "antd"
import { ArrowLeft, ArrowRight, Plus, X } from "lucide-react"
import { useMemo } from "react"
import Chart from "../../charts/Composition"
import { count } from "../../ui/format"
import type { Drill } from "./Audits"
import { type Axis, axes, grouped, type Row } from "./classification"

export const materialAxes: Axis[] = ["group", "material", "anode", "form", "capacity"]
const conditionAxes: Axis[] = ["group", "charge", "chargeMode", "discharge", "soc"]
interface Props {
  rows: Row[]
  dark: boolean
  active: Axis[]
  onChange: (keys: Axis[]) => void
  onChoose: (drill: Drill) => void
}

export default function Composition({ rows, dark, active, onChange, onChoose }: Props) {
  const remaining = (Object.keys(axes) as Axis[]).filter((k) => !active.includes(k))
  const { flows, max } = useMemo(() => {
    const groups = grouped(rows, (r) => JSON.stringify(active.map((k) => r.values[k])))
    const flows = Array.from(groups, ([key, items]) => ({
      key,
      files: items.length,
      path: active.map((k) => ({ text: items[0].values[k], query: {} })),
    })).sort((a, b) => b.files - a.files)
    return { flows, max: Math.max(...active.map((k) => new Set(rows.map((r) => r.values[k])).size)) }
  }, [active, rows])
  const select = (nodes: [number, string][]) => {
    const chosen = nodes.flatMap(([i, text]) => {
      const key = active[i]
      return key ? [{ key, text }] : []
    })
    if (chosen.length !== nodes.length) return
    onChoose({
      name: chosen.map(({ key, text }) => `${axes[key]} · ${text}`).join(" → "),
      match: (r) => chosen.every(({ key, text }) => r.values[key] === text),
    })
  }
  const move = (index: number, step: number) => {
    const keys = [...active]
    keys.splice(index + step, 0, ...keys.splice(index, 1))
    onChange(keys)
  }
  return (
    <>
      <div className="analysis-actions axis-presets">
        <Button size="small" type="text" onClick={() => onChange(materialAxes)}>
          材料与容量
        </Button>
        <Button size="small" type="text" onClick={() => onChange(conditionAxes)}>
          充放电工况
        </Button>
        {remaining.length > 0 && (
          <Dropdown
            trigger={["click"]}
            menu={{
              items: remaining.map((key) => ({ key, label: axes[key] })),
              onClick: ({ key }) => onChange([...active, key as Axis]),
            }}
          >
            <Button size="small" icon={<Plus size={14} />}>
              添加维度
            </Button>
          </Dropdown>
        )}
        <span className="context">共 {count(rows.length)} 块 · 点击节点或连线查看电池</span>
      </div>
      <div className="composition-scroll">
        <div style={{ minWidth: active.length * 140 }}>
          <div className="axis-editors">
            {active.map((key, i) => (
              <div key={key}>
                <Select
                  size="small"
                  variant="borderless"
                  aria-label={`第 ${i + 1} 列`}
                  value={key}
                  options={[key, ...remaining].map((value) => ({ value, label: axes[value] }))}
                  onChange={(value: Axis) => onChange(active.map((k) => (k === key ? value : k)))}
                />
                <div className="axis-tools">
                  <button type="button" title={`左移${axes[key]}`} disabled={!i} onClick={() => move(i, -1)}>
                    <ArrowLeft size={13} />
                  </button>
                  <button
                    type="button"
                    title={`右移${axes[key]}`}
                    disabled={i === active.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowRight size={13} />
                  </button>
                  <button
                    type="button"
                    title={`移除${axes[key]}`}
                    disabled={active.length <= 2}
                    onClick={() => onChange(active.filter((v) => v !== key))}
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
          {max <= 50 ? (
            <Chart rows={flows} dark={dark} onChoose={select} height={Math.max(295, max * 26 + 50)} />
          ) : (
            <Table
              rowKey="key"
              size="small"
              dataSource={flows}
              pagination={{ pageSize: 10, showSizeChanger: false }}
              columns={[
                ...active.map((key, i) => ({ title: axes[key], key, dataIndex: ["path", i, "text"] })),
                {
                  title: "电池数",
                  render: (_, row) => (
                    <button
                      type="button"
                      className="link"
                      onClick={() => select(row.path.map((value, i) => [i, value.text]))}
                    >
                      {count(row.files)}
                    </button>
                  ),
                },
              ]}
            />
          )}
        </div>
      </div>
      {max > 50 && <div className="context">单列有 {count(max)} 种取值，已按完整路径展示。点击数量查看电池。</div>}
    </>
  )
}
