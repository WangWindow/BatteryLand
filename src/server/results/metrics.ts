import { evaluateEstimates } from "../../contracts/compute/metrics"
import type { MetricSpec } from "../../contracts/http/experiments"
import type { Participant } from "../../contracts/http/federation"
import type { Estimate, Metrics } from "../../contracts/http/runs"
import { UserError } from "../errors"

export function metrics(rows: Estimate[], specs?: MetricSpec[]): Metrics | null {
  try {
    return evaluateEstimates(rows, specs)
  } catch (error) {
    if (error instanceof RangeError) throw new UserError(error.message, 409)
    throw error
  }
}

export function perClient(clients: Participant[], rows: Estimate[]) {
  if (!rows.length) return []
  return clients
    .filter((client) => client.counts.test > 0)
    .map(({ client, counts }) => {
      const local = rows.filter((row) => row.client === client)
      if (local.length !== counts.test) throw new UserError("客户端测试电芯与预测明细不符。", 409)
      const result = metrics(local)
      if (!result || result.evaluated !== counts.test) throw new UserError("客户端测试集缺少有效标签。", 409)
      return { client, metrics: result }
    })
}
