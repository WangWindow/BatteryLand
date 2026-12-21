import { Segmented, Select, Table, type TableProps } from "antd"
import { useMemo, useState } from "react"
import { clientLabel, isFederated } from "../../../contracts/compute/federation"
import { metricLabel, metricScores, metricUnit, metricValue, primaryMetric } from "../../../contracts/compute/metrics"
import type { MetricSpec } from "../../../contracts/http/experiments"
import type { EpochRecord, RunDetail } from "../../../contracts/http/runs"
import type { Line } from "../../charts/curves/LinePlot"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { metricTitle, scoreText } from "../../ui/metrics"
import { palette } from "../../ui/theme"
import { Events } from "./Events"

const Plot = feature(async () => ({ default: (await import("../../charts/curves/LinePlot")).LinePlot }))
const groups = [
  ["train", "Train"],
  ["validation", "Val"],
  ["test", "Test"],
] as const
type Group = (typeof groups)[number][0]

function availableMetrics(history: EpochRecord[], specs?: MetricSpec[]) {
  const values = new Map<string, number>()
  for (const record of history)
    for (const [group] of groups)
      for (const [name, value] of Object.entries(record[group]))
        if (typeof value === "number" && Number.isFinite(value) && !(group === "train" && name === "loss"))
          values.set(name, value)
  return specs?.filter((spec) => values.has(spec.name)) ?? metricScores(undefined, Object.fromEntries(values))
}

export function Training({ run, dark }: { run: RunDetail; dark: boolean }) {
  const [cursor, setCursor] = useState<number>()
  const [picked, setPicked] = useState<string>()
  const colors = palette(dark)
  const shades: Record<Group, string> = { train: colors.accent, validation: colors.success, test: colors.warning }
  const [client, setClient] = useState(0)
  const federation = isFederated(run.config) ? run.config : undefined
  const history = useMemo(
    () =>
      client
        ? run.history.flatMap((record) => {
            const data = record.clients?.find((c) => c.client === client)
            return data ? [{ ...data, epoch: record.epoch, stage: record.stage }] : []
          })
        : run.history,
    [client, run.history],
  )
  const available = useMemo(() => availableMetrics(history, run.config.metrics), [history, run.config.metrics])
  const hasLoss = history.some((item) => Number.isFinite(item.train.loss))
  const last = history.at(-1)
  if (!last || (!available.length && !hasLoss)) return <Events run={run} key={run.id} />
  const epoch = history.find((item) => item.epoch === cursor) ?? last
  const monitor = primaryMetric(run.config, last.stage)
  const metric =
    picked === "" && hasLoss
      ? undefined
      : (available.find((m) => m.name === picked) ?? available.find((m) => m.name === monitor?.name) ?? available[0])
  const value = (record: EpochRecord, group: Group) => {
    if (!metric) return group === "train" ? (record.train.loss ?? null) : null
    if (group === "train" && metric.name === "loss") return null
    return metricValue(metric, record[group][metric.name])
  }
  const reported = groups.filter(([group]) => history.some((record) => value(record, group) !== null))
  const step = federation ? "Round" : "Epoch"
  const title = metric ? metricTitle(metric) : "Loss"
  const unit = metric ? metricUnit(metric) : ""
  const selected = history.find((item) => item.epoch === run.bestEpoch)
  const saved = primaryMetric(run.config, selected?.stage)
  const lines: Line[] = reported.map(([group, label]) => ({
    id: group,
    label: `${label} ${metric ? metricLabel(metric) : "Loss"}`,
    unit,
    color: shades[group],
    points: history.map((record) => [record.epoch, value(record, group)]),
  }))
  const columns: TableProps<EpochRecord>["columns"] = [
    { title: step, dataIndex: "epoch", render: (n: number) => (n === run.bestEpoch ? `${n} · 已选` : n) },
    ...(history.some((item) => item.stage !== undefined) ? [{ title: "阶段", dataIndex: "stage" }] : []),
    ...(hasLoss && metric
      ? [
          {
            title: "Train Loss",
            align: "right" as const,
            render: (_: unknown, r: EpochRecord) => scoreText(r.train.loss, ""),
          },
        ]
      : []),
    ...reported.map(([group, label]) => ({
      title: `${label} ${title}`,
      align: "right" as const,
      render: (_: unknown, record: EpochRecord) => scoreText(value(record, group), ""),
    })),
  ]
  const options = available.map((spec) => ({ value: spec.name, label: metricLabel(spec) }))
  if (hasLoss) options.push({ value: "", label: "Train Loss" })
  return (
    <>
      <div className="run-row report-heading">
        {federation && (
          <Select<number>
            aria-label="联邦指标范围"
            value={client}
            onChange={setClient}
            style={{ width: 196 }}
            options={[
              { value: 0, label: "全局模型 · 全部客户端" },
              ...run.clients.map((p, i) => ({ value: p.client, label: clientLabel(federation, i, p.dataset) })),
            ]}
          />
        )}
        {options.length > 1 ? (
          <Segmented<string>
            className="metric-options"
            aria-label="曲线指标"
            value={metric?.name ?? ""}
            options={options}
            onChange={setPicked}
          />
        ) : (
          <h2>{title}</h2>
        )}
        <span className="spacer" />
        {run.bestEpoch != null && !client && (
          <span className="context">
            Checkpoint · {step} {run.bestEpoch}
            {saved &&
              run.validation != null &&
              ` · Val ${metricLabel(saved)} ${scoreText(run.validation, metricUnit(saved))}`}
          </span>
        )}
      </div>
      <div className="run-row">
        <span className="context">
          {step} {epoch.epoch}
        </span>
        {reported.map(([group, label]) => (
          <span key={group} style={{ color: shades[group] }}>
            ● {label} {scoreText(value(epoch, group), unit)}
          </span>
        ))}
      </div>
      <AsyncView label="训练曲线">
        <Plot
          dark={dark}
          active
          lines={lines}
          axis={step}
          min={1}
          max={last.epoch}
          cursor={epoch.epoch}
          onPick={(n) => setCursor(Math.round(n))}
        />
      </AsyncView>
      <Table<EpochRecord>
        rowKey="epoch"
        size="small"
        columns={columns}
        dataSource={[...history].reverse()}
        onRow={(row) => ({ onClick: () => setCursor(row.epoch) })}
        rowClassName={(row) => (row.epoch === epoch.epoch ? "picked-estimate" : "")}
        scroll={{ x: 540 }}
        pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
      />
    </>
  )
}
