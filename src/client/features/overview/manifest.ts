import { csv, download } from "../../ui/download"
import type { Row } from "./classification"

function manifest({ cell, values, checks }: Row) {
  const { metadata: m, quality: q } = cell.review.profile
  const w = cell.audit?.window
  return {
    source: cell.sourceName,
    group: cell.group,
    file: cell.name,
    sha256: cell.review.digest,
    paths: cell.paths,
    cell_id: m.cellId,
    form_factor: m.formFactor,
    cathode: m.cathode,
    anode: m.anode,
    electrolyte: m.electrolyte,
    nominal_capacity_ah: m.nominalAh,
    min_voltage_v: m.minVoltageV,
    max_voltage_v: m.maxVoltageV,
    temperature_min_c: q.temperatureMin,
    temperature_max_c: q.temperatureMax,
    temperature_records: q.temperatureCycles,
    soc_interval: m.socInterval,
    charge_rates_c: m.chargeRates,
    discharge_rates_c: m.dischargeRates,
    charge_protocol: cell.audit?.charge ?? null,
    discharge_protocol: cell.audit?.discharge ?? null,
    eol_cycles: cell.cycles,
    raw_label: cell.rawLabel,
    label_file: cell.labelFile,
    label_key: cell.labelKey,
    conflicting_labels: cell.conflicting,
    largest_label: cell.maxLabel,
    records: q.cycles,
    max_cycle: cell.maxCycle,
    points: q.points,
    valid_discharge_points: cell.validPoints,
    first_discharge_ah: cell.firstAh,
    categories: values,
    flags: checks.all,
    signal_issues: q.issues,
    statistics: q.stats ?? null,
    inspected: w?.inspected ?? null,
    first: w?.first ?? null,
    last: w?.last ?? null,
    contiguous: w?.contiguous ?? null,
    gaps: w?.gaps ?? null,
    invalid: w?.invalid ?? null,
    signals_present: w?.present ?? null,
    aligned: w?.aligned ?? null,
    timed: w?.timed ?? null,
    fields: w?.fields ?? null,
    examples: w?.examples ?? null,
    checked_at: new Date(cell.review.checkedAt).toISOString(),
  }
}

export function exportManifest(rows: Row[], format: string, incomplete: boolean) {
  const cells = rows.map(manifest)
  const name = `batteryland-cells${incomplete ? "-partial" : ""}`
  if (format === "csv") download(`${name}.csv`, csv(cells), "text/csv")
  else download(`${name}.json`, JSON.stringify({ incomplete, cells }, null, 2))
}
