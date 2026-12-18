import { InputNumber, Select } from "antd"
import { useId } from "react"
import { parameterHints, strategyDefaults, strategyHints } from "../../../contracts/compute/strategies"
import {
  type FederationStrategy,
  federationStrategies,
  type ServerOptimizer,
  type StrategyParameters,
  serverOptimizers,
} from "../../../contracts/http/federation"
import type { Room } from "./room"

const labels = {
  mu: "近端项 μ",
  server_lr: "服务端学习率",
  server_beta1: "一阶矩 β₁",
  server_beta2: "二阶矩 β₂",
  server_tau: "分母稳定项 τ",
  scaffold_server_lr: "服务端步长",
}
interface Props {
  room: Room
  update: (room: Partial<Room>) => void
}
export function StrategyFields({ room: { strategy, parameters }, update }: Props) {
  const id = useId()
  const defaults = strategyDefaults(strategy, parameters.server_optimizer)
  const fields = Object.keys(labels) as (keyof typeof labels)[]
  return (
    <>
      <div className="room-fields room-strategy">
        <label htmlFor={id}>
          聚合策略
          <Select
            id={id}
            aria-label="聚合策略"
            value={strategy}
            options={federationStrategies.map((value) => ({ value }))}
            onChange={(strategy: FederationStrategy) => update({ strategy, parameters: strategyDefaults(strategy) })}
          />
        </label>
        {strategy === "FedOpt" && (
          <label htmlFor={`${id}-optimizer`}>
            服务端优化器
            <Select
              id={`${id}-optimizer`}
              aria-label="服务端优化器"
              value={parameters.server_optimizer}
              options={serverOptimizers.map((value) => ({ value, label: value.toUpperCase() }))}
              onChange={(value: ServerOptimizer) => {
                const next = strategyDefaults(strategy, value)
                for (const k of fields)
                  if (next[k] !== undefined && parameters[k] !== undefined) next[k] = parameters[k]
                update({ parameters: next })
              }}
            />
          </label>
        )}
        {fields.map((key) => {
          const initial = defaults[key]
          if (initial === undefined) return null
          const beta = key.startsWith("server_beta")
          const label = key === "server_beta1" && parameters.server_optimizer === "sgd" ? "动量" : labels[key]
          const onChange = (value: number | null) => {
            const next: StrategyParameters = { ...parameters, [key]: value ?? initial }
            update({ parameters: next })
          }
          return (
            <label key={key} htmlFor={`${id}-${key}`} title={parameterHints[key]}>
              {label}
              <InputNumber
                id={`${id}-${key}`}
                aria-label={label}
                value={parameters[key] ?? initial}
                min={beta || key === "mu" ? 0 : 1e-12}
                max={beta ? 0.999999999999 : undefined}
                step={0.01}
                onChange={onChange}
              />
            </label>
          )
        })}
      </div>
      <p className="fine-print">{strategyHints[strategy]}</p>
    </>
  )
}
