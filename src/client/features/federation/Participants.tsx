import { Segmented, Select, Table, type TableProps } from "antd"
import { useState } from "react"
import { clientLabel, isFederated } from "../../../contracts/compute/federation"
import { metricValue } from "../../../contracts/compute/metrics"
import { type IncludedRole, partitionLabel } from "../../../contracts/http/datasets"
import type { MetricValues, RunDetail } from "../../../contracts/http/runs"
import { count } from "../../ui/format"
import { metricTitle, scoreText } from "../../ui/metrics"
import { roleLabels } from "../datasets/labels"

interface Props {
  run: RunDetail
  removedSplits: string[]
  onBrowse: (version: string, split: string) => void
}

export function Participants({ run, removedSplits, onBrowse }: Props) {
  const [round, setRound] = useState<number>()
  const [picked, setPicked] = useState<IncludedRole>()
  const { history, config } = run
  if (!isFederated(config)) return null
  const records = history.filter((record) => record.clients?.length)
  const current = records.find((record) => record.epoch === (round ?? run.bestEpoch)) ?? records.at(-1)
  const groups = (["validation", "test", "train"] as const).filter((group) => run.counts[group] > 0)
  const group = groups.find((key) => key === picked) ?? groups[0] ?? "train"
  const rows = run.clients.map((p, index) => ({
    client: p.client,
    name: clientLabel(config, index),
    part: p,
    size: p.counts[group],
    metrics: current?.clients?.find((c) => c.client === p.client)?.[group],
  }))
  const columns: TableProps<(typeof rows)[number]>["columns"] = [
    { title: "客户端", width: 154, ellipsis: true, dataIndex: "name" },
    {
      title: "数据划分",
      width: 266,
      ellipsis: true,
      render: (_, row) =>
        removedSplits.includes(row.part.splitId) ? (
          <span className="context">{partitionLabel(row.part)} · 快照</span>
        ) : (
          <button type="button" className="link" onClick={() => onBrowse(row.part.versionId, row.part.splitId)}>
            {partitionLabel(row.part)}
          </button>
        ),
    },
    { title: `${roleLabels[group]}电芯`, width: 90, align: "right", render: (_, row) => count(row.size) },
  ]
  const measures = (config.metrics ?? []).map((spec) => ({
    title: metricTitle(spec),
    key: spec.name,
    value: (metrics: MetricValues) => metricValue(spec, metrics[spec.name]),
  }))
  if (group === "train" && current?.train.loss != null)
    measures.push({ title: "Local Loss", key: "loss", value: (values) => values.loss ?? null })
  if (current)
    for (const measure of measures)
      columns.push({
        key: measure.key,
        title: measure.title,
        align: "right",
        width: Math.max(110, measure.title.length * 14 + 20),
        render: (_, row) => scoreText(row.metrics ? measure.value(row.metrics) : null, ""),
      })
  return (
    <>
      <div className="run-row report-heading">
        <h2>客户端对比</h2>
        {current && (
          <Select
            aria-label="选择 Round"
            value={current.epoch}
            style={{ width: 174 }}
            options={records.map((r) => ({
              value: r.epoch,
              label: `Round ${r.epoch}${r.epoch === run.bestEpoch ? " · 保存权重" : ""}`,
            }))}
            onChange={setRound}
          />
        )}
        <Segmented
          aria-label="对比数据组"
          value={group}
          options={groups.map((value) => ({ value, label: roleLabels[value] }))}
          onChange={setPicked}
        />
        {current && <span className="context">聚合后的全局模型</span>}
      </div>
      <Table
        rowKey="client"
        size="small"
        dataSource={rows}
        columns={columns}
        pagination={false}
        scroll={{ x: "max-content" }}
        summary={() =>
          current && (
            <Table.Summary.Row>
              <Table.Summary.Cell index={0} colSpan={2}>
                全部客户端
              </Table.Summary.Cell>
              <Table.Summary.Cell index={2} align="right">
                {count(run.counts[group])}
              </Table.Summary.Cell>
              {measures.map((measure, index) => (
                <Table.Summary.Cell key={measure.key} index={index + 3} align="right">
                  {scoreText(measure.value(current[group]), "")}
                </Table.Summary.Cell>
              ))}
            </Table.Summary.Row>
          )
        }
      />
    </>
  )
}
