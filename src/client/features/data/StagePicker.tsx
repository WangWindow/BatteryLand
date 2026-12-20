import { Button, Dropdown } from "antd"
import { ChevronDown } from "lucide-react"
import { useMemo } from "react"
import { type Cell, retention } from "./measurements"
import { sohBaseline, sohThreshold } from "./soh"

export function StagePicker({ cell, onPick }: { cell: Cell; onPick: (index: number) => void }) {
  const cycles = cell.preview.cycles
  const baseline = sohBaseline(cell.preview.metadata.nominalAh, cell.baseline)
  const choices = useMemo(() => {
    const stages = [
      { name: "首条记录", index: 0 },
      { name: "记录中点", index: Math.floor((cycles.length - 1) / 2) },
      { name: "末条记录", index: cycles.length - 1 },
    ]
    for (const level of [95, 90, 85, sohThreshold]) {
      const index = cycles.findIndex((c) => {
        const value = retention(c, baseline)
        return value !== null && value > 0 && value <= level
      })
      stages.push({ name: `首次 SOH ≤ ${level}%`, index })
    }
    return stages.map(({ name, index }, i) => ({
      key: String(i),
      label: `${name} · ${index < 0 ? "无记录" : `第 ${index + 1} 条`}`,
      disabled: index < 0,
      index,
    }))
  }, [cycles, baseline])
  return (
    <Dropdown
      trigger={["click"]}
      menu={{ items: choices.map(({ index, ...item }) => ({ ...item, onClick: () => onPick(index) })) }}
    >
      <Button size="small" title="按记录位置或 SOH 首次达到的阈值定位">
        定位阶段
        <ChevronDown size={13} />
      </Button>
    </Dropdown>
  )
}
