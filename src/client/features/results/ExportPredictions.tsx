import { App, Button, Dropdown } from "antd"
import { ChevronDown, Download } from "lucide-react"
import { aggregation } from "../../../contracts/compute/federation"
import { evaluationRole, isEvaluation, isOnnx, predictionRange } from "../../../contracts/http/experiments"
import type { Estimate, RunReport } from "../../../contracts/http/runs"
import { saveCopy } from "../../editor/documents"
import { downloadPrefix } from "../../ui/format"
import { absoluteError, errorReduction, relativeError } from "./comparison"

function field(value: string | number | null | undefined) {
  if (value == null) return ""
  if (typeof value === "number") return String(value)
  // Keep numeric measurements numeric. Only protect user-controlled text that resembles a formula.
  const prefix = /^(?:[\t\n\r]|\s*[=+@-])/.test(value.normalize("NFKC")) ? "'" : ""
  return `"${prefix}${value.replaceAll('"', '""')}"`
}

function csv(base: RunReport, runs: RunReport[], selection?: Estimate[]) {
  const reference = new Map((selection ?? base.estimates).map((e) => [e.digest, e]))
  const lines = [
    "reference_run,run,run_id,experiment,revision,model,method,evaluation_role,metric_aggregation,test_key,build_id,model_sha256,points_per_cycle,source_id,dataset_version_id,split_id,cell_sha256,group,file,client,early_cycles,observation_min,observation_max,last_cycle,actual_eol,predicted_eol,absolute_error,relative_error_percent,error_reduction,p05,p95,covered,export_model,precision,absolute_prediction_difference",
  ]
  for (const run of runs) {
    const identity = [
      base.number,
      run.number,
      run.id,
      run.name,
      run.revision,
      run.config.model,
      run.trial?.method ??
        (run.clients.length ? aggregation(run.config) : isEvaluation(run.config) ? "inference" : "baseline"),
      evaluationRole(run.config),
      run.metrics?.aggregation,
      run.testKey,
      run.environment.buildId,
      isEvaluation(run.config) ? run.config.model_sha256 : null,
      run.config.points_per_cycle,
    ]
      .map(field)
      .join(",")
    const range = predictionRange(run.config)
    for (const row of run.estimates) {
      const anchor = reference.get(row.digest)
      if (!anchor) continue
      const { actual, lower, upper } = row
      const covered =
        actual === null || lower === null || upper === null ? null : Number(actual >= lower && actual <= upper)
      const client = run.clients.find((c) => c.client === row.client)
      const cells = [
        row.sourceId ?? client?.sourceId ?? run.sourceId,
        client?.versionId ?? run.config.dataset_version_id,
        client?.splitId ?? run.config.split_id,
        row.digest,
        row.group,
        row.name,
        row.client,
        run.config.early_cycles,
        range.min,
        range.max,
        row.window?.last,
        actual,
        row.estimate,
        absoluteError(row),
        relativeError(row),
        run === base ? null : errorReduction(anchor, row),
        lower,
        upper,
        covered,
        isOnnx(run.config) ? run.config.export_model : null,
        isOnnx(run.config) ? run.config.precision : null,
        run === base ? null : Math.abs(anchor.estimate - row.estimate),
      ]
      lines.push(`${identity},${cells.map(field).join(",")}`)
    }
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`
}

function json(runs: RunReport[], intersection: boolean) {
  return JSON.stringify(
    runs.map((item) => ({
      id: item.id,
      number: item.number,
      name: item.name,
      revision: item.revision,
      counts: item.counts,
      dataset: item.dataset,
      sourceId: item.sourceId,
      config: item.config,
      environment: item.environment,
      trial: item.trial,
      metrics: item.metrics,
      inference: item.inference,
      testKey: item.testKey,
      predictionRange: predictionRange(item.config),
      evaluationScope: intersection ? "common-labelled" : "all",
      estimates: item.estimates,
    })),
    null,
    2,
  )
}

export function ExportPredictions({
  base,
  runs,
  rows,
  intersection,
}: {
  base: RunReport
  runs: RunReport[]
  rows: Estimate[]
  intersection: boolean
}) {
  const { message } = App.useApp()
  const download = async (key: string) => {
    const selected = key === "filtered"
    const extension = key === "json" ? "json" : "csv"
    const name = `${downloadPrefix(base)}-predictions${intersection ? "-common" : ""}${selected ? "-filtered" : ""}.${extension}`
    try {
      const content = extension === "json" ? json(runs, intersection) : csv(base, runs, selected ? rows : undefined)
      message.success(await saveCopy(name, content))
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) message.error("未能导出结果。")
    }
  }

  return (
    <Dropdown
      trigger={["click"]}
      menu={{
        onClick: ({ key }) => void download(key),
        items: [
          { key: "json", label: intersection ? "共同电芯预测与配置（JSON）" : "全部预测与配置（JSON）" },
          { key: "csv", label: intersection ? "共同电芯（CSV）" : "全部电芯（CSV）" },
          ...(rows.length < base.estimates.length
            ? [{ key: "filtered", label: `当前筛选的 ${rows.length} 块电芯（CSV）`, disabled: !rows.length }]
            : []),
        ],
      }}
    >
      <Button icon={<Download size={14} />}>
        导出结果 <ChevronDown size={13} />
      </Button>
    </Dropdown>
  )
}
