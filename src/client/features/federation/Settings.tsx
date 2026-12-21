import { Input, InputNumber, Select } from "antd"
import {
  numericFields,
  parameterHints,
  strategyDefaults,
  strategyHints,
  validateParameters,
} from "../../../contracts/compute/strategies"
import { type Devices, deviceName, gpuName } from "../../../contracts/http/devices"
import { numberFields } from "../../../contracts/http/experiments"
import { serverOptimizers, simulationStrategies } from "../../../contracts/http/federation"
import type { Change } from "../experiments/yaml"
import type { SimulationPlan } from "./plan"

interface Props {
  plan: SimulationPlan
  devices?: Devices
  patch: (...changes: Change[]) => void
  onWindow: (cycles: number) => void
}

export function Settings({ plan, devices, patch, onWindow }: Props) {
  const { strategy, params } = plan
  const defaults = strategy ? strategyDefaults(strategy, params.server_optimizer) : {}
  const optimizer = params.server_optimizer ?? defaults.server_optimizer
  const invalid = new Set<string>()
  if (strategy) validateParameters(strategy, params, (key) => invalid.add(key))
  const setOptimizer = (value: string) => {
    if (!strategy) return
    const next = strategyDefaults(strategy, value)
    for (const { key } of numericFields) {
      if (key in next && params[key] !== undefined) next[key] = params[key]
    }
    patch(["mate.federation.params", next])
  }
  const { min, max } = numberFields.epochs
  const hardware = devices?.gpus.map((g) => ({ value: `cuda:${g.index}`, label: gpuName(g) })) ?? []
  const value = (path: string) => (n: number | null) => {
    if (n != null) patch([path, n])
  }
  return (
    <>
      <section>
        <div className="simulation-fields">
          <label htmlFor="simulation-name" className="simulation-title">
            方案名称
            <Input
              id="simulation-name"
              value={plan.name}
              maxLength={80}
              onChange={(e) => patch(["mate.experiment", e.target.value])}
            />
          </label>
          <label htmlFor="simulation-epochs">
            Local Epochs
            <InputNumber
              id="simulation-epochs"
              aria-label="Local Epochs"
              precision={0}
              min={min}
              max={max}
              value={plan.epochs}
              onChange={value("mate.epochs")}
            />
          </label>
          <label htmlFor="simulation-cutoff">
            观察窗口（圈）
            <InputNumber
              id="simulation-cutoff"
              aria-label="观察窗口"
              precision={0}
              min={numberFields.early_cycles.min}
              max={numberFields.early_cycles.max}
              value={plan.cutoff}
              onChange={(n) => {
                if (n != null) onWindow(n)
              }}
            />
          </label>
          <label htmlFor="simulation-device">
            计算设备
            <Select
              id="simulation-device"
              aria-label="计算设备"
              value={plan.device}
              options={[{ value: "auto", label: deviceName("auto") }, ...hardware]}
              onChange={(device) => patch(["mate.device", device])}
            />
          </label>
        </div>
      </section>
      <section>
        <div className="experiment-row">
          <h2>全局聚合</h2>
          {strategy && <span className="context">{strategyHints[strategy]}</span>}
        </div>
        <div className="simulation-fields">
          <label htmlFor="simulation-strategy">
            聚合策略
            <Select
              id="simulation-strategy"
              aria-label="聚合策略"
              value={strategy}
              options={simulationStrategies.map((s) => ({ value: s, label: s }))}
              onChange={(s) => {
                const next = strategyDefaults(s)
                patch(
                  ["mate.federation.strategy", s],
                  ["mate.federation.params", Object.keys(next).length ? next : undefined],
                )
              }}
            />
          </label>
          <label htmlFor="simulation-rounds">
            Rounds
            <InputNumber
              id="simulation-rounds"
              aria-label="Rounds"
              precision={0}
              min={min}
              max={max}
              value={plan.rounds}
              onChange={value("mate.federation.rounds")}
            />
          </label>
          {"server_optimizer" in defaults && (
            <label htmlFor="simulation-optimizer" title={parameterHints.server_optimizer}>
              服务端优化器
              <Select
                id="simulation-optimizer"
                aria-label="服务端优化器"
                value={typeof optimizer === "string" ? optimizer : undefined}
                status={invalid.has("server_optimizer") ? "error" : undefined}
                options={serverOptimizers.map((o) => ({ value: o, label: o }))}
                onChange={setOptimizer}
              />
            </label>
          )}
          {numericFields
            .filter(({ key }) => key in defaults)
            .map(({ key, rule }) => (
              <label htmlFor={`simulation-${key}`} key={key} title={parameterHints[key]}>
                {rule.title}
                <InputNumber
                  id={`simulation-${key}`}
                  aria-label={rule.title}
                  value={typeof params[key] === "number" ? params[key] : defaults[key]}
                  status={invalid.has(key) ? "error" : undefined}
                  min={rule.minimum}
                  max={rule.maximum}
                  step={0.001}
                  onChange={value(`mate.federation.params.${key}`)}
                />
              </label>
            ))}
        </div>
      </section>
    </>
  )
}
