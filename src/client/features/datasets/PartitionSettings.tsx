import { App, Button, InputNumber, Segmented, Select, Tooltip } from "antd"
import { Dices, Info, Pin, PinOff } from "lucide-react"
import {
  defaultParameters,
  includedRoles,
  type SplitParameters,
  type SplitPreview,
} from "../../../contracts/http/datasets"
import { count } from "../../ui/format"
import { roleLabels } from "./labels"

interface Props {
  value: SplitParameters
  preview?: SplitPreview
  onChange: (parameters: SplitParameters) => void
}

const presets = [
  { key: "standard", label: "训练、验证、测试", ratios: defaultParameters.ratios },
  { key: "training", label: "仅训练 · 可用作联邦客户端", ratios: { train: 100, validation: 0, test: 0 } },
  { key: "evaluation", label: "仅评估 · 验证组", ratios: { train: 0, validation: 100, test: 0 } },
  { key: "test", label: "仅评估 · 测试组", ratios: { train: 0, validation: 0, test: 100 } },
  { key: "validation", label: "训练与验证", ratios: { train: 80, validation: 20, test: 0 } },
]
export function validRatios({ mode, ratios }: SplitParameters) {
  return mode !== "random" || ratios.train + ratios.validation + ratios.test === 100
}

export function PartitionSettings({ value, preview, onChange }: Props) {
  const { modal } = App.useApp()
  const { seed, mode, pins, ratios } = value
  const preset = presets.find((entry) => includedRoles.every((role) => entry.ratios[role] === ratios[role]))
  function applyPreset(key: string) {
    const next = presets.find((p) => p.key === key)
    if (!next) return
    const keep = pins.filter((pin) => pin.role === "excluded" || next.ratios[pin.role] > 0)
    const apply = () => onChange({ ...value, ratios: next.ratios, pins: keep })
    if (keep.length === pins.length) return apply()
    modal.confirm({
      title: "切换用途？",
      content: `将取消 ${pins.length - keep.length} 项与新用途不兼容的手动分配。手动排除的电芯保持不变。`,
      onOk: apply,
      okText: "切换",
      cancelText: "取消",
    })
  }
  function changeMode(next: SplitParameters["mode"]) {
    const switching = (next === "inference") !== (mode === "inference")
    const keep = switching ? pins.filter((pin) => pin.role === "excluded") : pins
    const apply = () =>
      onChange({
        ...value,
        mode: next,
        pins: keep,
        ...(!validRatios({ ...value, mode: "random" }) && next === "random"
          ? { ratios: defaultParameters.ratios, seed: defaultParameters.seed }
          : {}),
      })
    if (keep.length === pins.length) return apply()
    modal.confirm({
      title: "切换划分方式？",
      content: "仅推理与训练的指定用途不同。草稿将保留手动排除项，其他指定项会重置。",
      okText: "切换并重置",
      cancelText: "取消",
      onOk: apply,
    })
  }
  function freeze() {
    if (!preview) return
    const pinned = preview.assignments.filter((row) => row.role !== "excluded" || row.reason === "pinned")
    onChange({ ...value, mode: "manual", pins: pinned.map(({ id, role }) => ({ id, role })) })
  }
  return (
    <div className="partition-settings">
      <div className="split-bar">
        <Segmented<SplitParameters["mode"]>
          aria-label="划分方式"
          value={mode}
          onChange={changeMode}
          options={[
            { value: "random", label: "按比例随机" },
            { value: "manual", label: "手动分配" },
            { value: "inference", label: "仅推理" },
          ]}
        />
        {mode === "random" ? (
          <>
            <Select
              aria-label="划分用途"
              style={{ width: 204 }}
              value={preset?.key}
              onChange={applyPreset}
              placeholder="自定义比例"
              options={presets.map(({ key, label }) => ({ value: key, label }))}
            />
            <div className="split-percent">
              {includedRoles.map((role) => (
                <label key={role} htmlFor={`ratio-${role}`}>
                  {roleLabels[role]}
                  <InputNumber
                    id={`ratio-${role}`}
                    aria-label={`${roleLabels[role]}比例`}
                    min={0}
                    max={100}
                    precision={0}
                    value={ratios[role]}
                    suffix="%"
                    controls={false}
                    onChange={(n) => onChange({ ...value, ratios: { ...ratios, [role]: n ?? 0 } })}
                  />
                </label>
              ))}
            </div>
            <div className="split-seed">
              <label htmlFor="split-seed">
                种子
                <InputNumber
                  id="split-seed"
                  value={seed}
                  min={0}
                  max={2147483647}
                  aria-label="随机种子"
                  controls={false}
                  precision={0}
                  onChange={(n) => onChange({ ...value, seed: n ?? 0 })}
                />
              </label>
              <Button
                type="text"
                onClick={() => onChange({ ...value, seed: Math.floor(Math.random() * 2147483648) })}
                title="重新生成随机种子"
                aria-label="重新生成随机种子"
                icon={<Dices size={16} />}
              />
            </div>
            <Tooltip title="比例按可用身份组数计算。优先保留手动指定项，其他成员依种子分配。样本量允许时每个非零分组至少保留一块。">
              <Info className="context" size={15} />
            </Tooltip>
          </>
        ) : mode === "inference" ? (
          <span className="context">可使用训练权重或 ONNX，允许无 EOL 标签的电芯。</span>
        ) : (
          <span className="context">为每个可用身份组指定用途。内容相同的副本只需指定一份。</span>
        )}
      </div>
      <div className="split-bar">
        <span className={validRatios(value) ? "context" : "negative"}>
          {validRatios(value)
            ? `已指定 ${count(pins.length)} 项。${mode === "random" ? "不使用的组填 0。手动指定优先，其余按比例分配。" : mode === "inference" ? "所有可用成员归入测试组，可手动排除。" : "未分配项会阻止保存。"}`
            : "三项合计应为 100%，不使用的组填 0。"}
        </span>
        <div className="spacer" />
        {mode === "random" && (
          <Button
            type="text"
            size="small"
            disabled={!preview || !!preview.blockers.length}
            icon={<Pin size={14} />}
            onClick={freeze}
          >
            固定当前分配
          </Button>
        )}
        <Button
          type="text"
          size="small"
          icon={<PinOff size={14} />}
          disabled={!pins.length}
          onClick={() => onChange({ ...value, pins: [] })}
        >
          清除指定
        </Button>
      </div>
    </div>
  )
}
