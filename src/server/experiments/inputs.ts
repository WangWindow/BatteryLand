import type { Database } from "bun:sqlite"
import { isFederated } from "../../contracts/compute/federation"
import { isTransfer } from "../../contracts/compute/transfer"
import { extensionDigests } from "../../contracts/http/components"
import { type ExperimentConfig, isOnnx, isWeightEvaluation } from "../../contracts/http/experiments"

/** Index only live bindings. Deletion checks must not need to parse every saved document. */
export function indexInputs(db: Database, id: string, config: ExperimentConfig) {
  const source = isTransfer(config) ? config.source_run_id : isWeightEvaluation(config) ? config.weight_run_id : null
  const imported = source && db.query("SELECT 1 FROM imported_weights WHERE id=?").get(source)
  const asset = isOnnx(config) ? config.model_asset_id : null
  const clients = isFederated(config) ? config.additional_splits : []
  const kind =
    asset || isWeightEvaluation(config) ? "evaluate" : source ? "transfer" : clients.length ? "federated" : "train"
  db.run(
    `INSERT INTO experiment_inputs(experiment_id,kind,source_id,weight_id,asset_id,clients,component_pins) VALUES(?,?,?,?,?,?,?)
          ON CONFLICT(experiment_id) DO UPDATE SET kind=excluded.kind,source_id=excluded.source_id,weight_id=excluded.weight_id,
          asset_id=excluded.asset_id,clients=excluded.clients,component_pins=excluded.component_pins`,
    [
      id,
      kind,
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
