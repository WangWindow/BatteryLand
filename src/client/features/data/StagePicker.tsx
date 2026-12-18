import { Button, Dropdown } from "antd"
import { ChevronDown } from "lucide-react"
import { useMemo } from "react"
import { type Cell, retention } from "./measurements"

export function StagePicker({ cell, onPick }: { cell: Cell; onPick: (index: number) => void }) {
  const cycles = cell.preview.cycles
  const baseline = cell.baseline
  const choices = useMemo(() => {
    const stages = [
      { name: "首条记录", index: 0 },
      { name: "记录中点", index: Math.floor((cycles.length - 1) / 2) },
      { name: "末条记录", index: cycles.length - 1 },
    ]
    for (const level of [95, 90, 85, 80]) {
      const index = cycles.findIndex((c) => {
        const value = retention(c, baseline)
        return value !== null && value > 0 && value <= level
      })
      stages.push({ name: `首次保持率 ≤ ${level}%`, index })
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
      <Button size="small" title="按采集顺序或首次达到的正容量保持率定位。单圈波动也可能跨过阈值，不能替代寿命标签。">
        定位阶段
        <ChevronDown size={13} />
      </Button>
    </Dropdown>
  )
}
