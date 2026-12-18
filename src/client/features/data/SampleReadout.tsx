import { InputNumber, Spin } from "antd"
import { channels } from "../../../contracts/compute/signals"
import type { SignalWindow } from "../../../contracts/http/signals"
import { count } from "../../ui/format"
import { measures, quantity } from "./measurements"
import { RetrySignal } from "./RetrySignal"
import { type SampleRange, type SignalSource, useSample } from "./useSignalWindow"

interface Row {
  source: SignalSource
  data: SignalWindow
  sample: number
  active: boolean
}

function Values({ source, data, sample, active }: Row) {
  const row = useSample(source, sample, data, active)
  if (row.error)
    return (
      <span className="row-message negative">
        {row.error.message} <RetrySignal source={source} error={row.error} />
      </span>
    )
  if (!row.data) return <Spin size="small" />
  return channels.map((key) => {
    const value = row.data?.values[key][row.offset]
    const { name, unit } = measures[key]
    return (
      <span key={key} title={value == null ? "缺测" : `${value} ${unit}`}>
        <small>{name}</small>
        {value == null ? "缺测" : quantity(value, unit, 5)}
      </span>
    )
  })
}

interface ReadoutProps extends Omit<Row, "data"> {
  data?: SignalWindow
  points: number
  range: SampleRange
  onChange?: (value: number) => void
}

/** One cursor for the current and reference rows. Values retain each cycle's own timestamp. */
export function SampleReadout({ source, data, points, range, sample, active, onChange }: ReadoutProps) {
  return (
    <div className="readout">
      {onChange ? (
        <label htmlFor="sample-index">
          原始索引
          <InputNumber
            id="sample-index"
            aria-label="原始采样索引"
            size="small"
            value={sample}
            min={range.start}
            max={range.end - 1}
            precision={0}
            onChange={(next) => {
              if (next !== null) onChange(next)
            }}
          />
        </label>
      ) : (
        <span className="reference-sample">参照 · {count(sample)}</span>
      )}
      {sample >= points ? (
        <span className="row-message context">
          {onChange ? "当前" : "参照"}循环共 {count(points)} 点，索引超出范围。
        </span>
      ) : data && sample >= data.start && sample < data.end ? (
        <Values source={source} data={data} sample={sample} active={active} />
      ) : (
        <Spin size="small" />
      )}
    </div>
  )
}
