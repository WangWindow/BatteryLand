import worker from "../../compute/batteryland_compute/__main__.py" with { type: "text" }
import data from "../../compute/batteryland_compute/data/features.py" with { type: "text" }
import inference from "../../compute/batteryland_compute/export/inference.py" with { type: "text" }
import models from "../../compute/batteryland_compute/models/cycle.py" with { type: "text" }
import eol from "../../compute/batteryland_compute/training/eol.py" with { type: "text" }
import federated from "../../compute/batteryland_compute/training/federated.py" with { type: "text" }
import type { Scope } from "../../contracts/compute/components/catalog"
import { components, scopeLabels, scopes, taskTypes } from "../../contracts/compute/components/catalog"
import { bindingKey, type Registration } from "../../contracts/http/components"
import { modelCatalog } from "../../contracts/http/experiments"
import { fingerprint } from "../data/catalog"
import { metrics } from "../results/metrics"

function implementation(scope: Scope, type: string): [string, string] {
  if (scope === "metric") return ["metrics.js", metrics.toString()]
  if (scope === "runtime") return ["__main__.py", worker]
  if (scope === "datafactory") return ["features.py", data]
  if (scope === "model") return type === "ONNX" ? ["inference.py", inference] : ["cycle.py", models]
  if (scope === "task" && type === "BatteryLifeFederated") return ["federated.py", federated]
  return ["eol.py", eol]
}

const required: Partial<Record<Scope, string[]>> = {
  datafactory: ["early_cycle_threshold", "charge_discharge_len"],
  model: ["d_ff", "d_model", "e_layers", "d_layers", "dropout"],
  optimizers: ["model", "lr"],
  schedulers: ["train_epochs", "max_lr"],
  metric: ["k"],
  hook: ["interval"],
  others: ["enable", "patience", "least_epoch", "monitor", "which_is_better"],
}
function description(scope: Scope, type: string) {
  if (scope === "task") return taskTypes[type as keyof typeof taskTypes]
  if (scope === "model") return type === "ONNX" ? "固定输入的单电池寿命推理" : (modelCatalog[type]?.description ?? type)
  return `${scopeLabels[scope]} · ${type}`
}

export function sha(source: string) {
  return new Bun.CryptoHasher("sha256").update(source).digest("hex")
}

export const builtinSources = new Map<string, string>()
export const builtins: Registration[] = scopes.flatMap((scope) =>
  components[scope].map(({ type, params }) => {
    const [filename, source] = implementation(scope, type)
    const digest = sha(source)
    builtinSources.set(bindingKey(scope, type), source)
    const parameters = params.map((name) => ({
      name,
      required: type !== "CPTransformer" && !!required[scope]?.includes(name),
    }))
    return {
      scope,
      type,
      parameters,
      digest,
      key: fingerprint([scope, type, digest]),
      filename,
      origin: "builtin" as const,
      symbol: type,
      state: "enabled" as const,
      updatedAt: null,
      summary: description(scope, type),
    }
  }),
)
