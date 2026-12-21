import type { Database } from "bun:sqlite"
import { parse } from "yaml"
import { record } from "../../contracts/compute/components/catalog"
import { isFederated } from "../../contracts/compute/federation"
import { isTransfer } from "../../contracts/compute/transfer"
import { bindingKey, extensionDigests } from "../../contracts/http/components"
import { type ExperimentConfig, isOnnx, isWeightEvaluation } from "../../contracts/http/experiments"

/** Read historical YAML without requiring its components to still be installed. */
export function indexComponents(db: Database, id: string, yaml: string) {
  db.run("DELETE FROM experiment_components WHERE experiment_id=?", [id])
  let raw: unknown
  try {
    raw = parse(yaml, { maxAliasCount: 0 })
  } catch {
    // Unsupported legacy documents must still open from history.
    return
  }
  if (!record(raw)) return
  const link = db.query("INSERT OR IGNORE INTO experiment_components(binding,experiment_id) VALUES(?,?)")
  let task: string | undefined
  for (const [key, value] of Object.entries(raw)) {
    const scope = key.toLowerCase()
    if (scope === "mate") continue
    for (const item of Array.isArray(value) ? value : [value]) {
      if (!record(item) || typeof item.type !== "string" || !item.type.trim()) continue
      link.run(bindingKey(scope, item.type), id)
      if (scope === "task") task = item.type
    }
  }
  if (typeof raw.model === "string") link.run(bindingKey("model", raw.model), id)
  return task
}

/** Index only live bindings. Deletion checks must not need to parse every saved document. */
export function indexInputs(db: Database, id: string, config: ExperimentConfig) {
  const source = isTransfer(config) ? config.source_run_id : isWeightEvaluation(config) ? config.weight_run_id : null
  const imported = source && db.query("SELECT 1 FROM imported_weights WHERE id=?").get(source)
  const asset = isOnnx(config) ? config.model_asset_id : null
  const clients = isFederated(config) ? config.additional_splits : []
  const kind =
    asset || isWeightEvaluation(config) ? "evaluate" : source ? "transfer" : clients.length ? "federated" : "train"
  db.run(
    `INSERT INTO experiment_inputs(experiment_id,kind,task_type,source_id,weight_id,asset_id,clients,component_pins)
     VALUES(?,?,?,?,?,?,?,?)
     ON CONFLICT(experiment_id) DO UPDATE SET kind=excluded.kind,task_type=excluded.task_type,
       source_id=excluded.source_id,weight_id=excluded.weight_id,asset_id=excluded.asset_id,
       clients=excluded.clients,component_pins=excluded.component_pins,removed_input=NULL,source_split_id=NULL`,
    [
      id,
      kind,
      config.platform?.task ?? null,
      imported ? null : source,
      imported ? source : null,
      asset,
      JSON.stringify(clients),
      JSON.stringify(extensionDigests(config.extensions)),
    ],
  )
  if (clients.length) {
    const link = db.query("INSERT OR IGNORE INTO client_dependencies(split_id, experiment_id) VALUES(?,?)")
    for (const split of clients) link.run(split, id)
  }
}
