import { Select, Table, type TableProps } from "antd"
import { useState } from "react"
import { aggregation, clientLabel, isFederated } from "../../../contracts/compute/federation"
import type { Participant } from "../../../contracts/http/federation"
import type { RunDetail } from "../../../contracts/http/runs"
import { decimal } from "../../ui/format"

export function ClientRounds({
  run,
  onBrowse,
}: {
  run: RunDetail
  onBrowse: (version: string, split: string) => void
}) {
  const [chosen, setChosen] = useState<number>()
  const round = chosen ?? run.bestEpoch ?? run.epoch
  const selected = new Map(run.clientRounds.filter((r) => r.epoch === round).map((r) => [r.client, r]))
  const metrics = new Map(run.clientMetrics.map((r) => [r.client, r.metrics]))
  const { config } = run
  if (!isFederated(config)) return null
  const client: NonNullable<TableProps<Participant>["columns"]>[number] = {
    title: "客户端与划分",
    width: 240,
    ellipsis: true,
    render: (_, c) => (
      <button
        type="button"
        className="link truncate"
        title={c.dataset}
        onClick={() => onBrowse(c.versionId, c.splitId)}
      >
        {clientLabel(config, c.client - 1)} · {c.dataset} D{c.version} / S{c.split}
      </button>
    ),
  }
  const progress: TableProps<Participant>["columns"] = [
    client,
    { title: "训练 / 验证", align: "right", render: (_, p) => `${p.counts.train} / ${p.counts.validation}` },
    { title: "聚合权重", align: "right", render: (_, p) => `${decimal((100 * p.counts.train) / run.counts.train)}%` },
    {
      title: "本地损失",
      align: "right",
      render: (_, p) => {
        const value = selected.get(p.client)?.loss
        return value === undefined ? "—" : Number(value.toPrecision(5))
      },
    },
    { title: "本地 MAE", align: "right", render: (_, p) => decimal(selected.get(p.client)?.localMAE) },
    { title: "全局训练 MAE", align: "right", render: (_, p) => decimal(selected.get(p.client)?.training) },
    { title: "全局测试 MAE", align: "right", render: (_, p) => decimal(selected.get(p.client)?.test) },
    { title: "全局验证 MAE", align: "right", render: (_, p) => decimal(selected.get(p.client)?.validation) },
  ]
  const results: TableProps<Participant>["columns"] = [
    client,
    { title: "测试电芯", align: "right", render: (_, p) => p.counts.test },
    { title: "MAE · 圈", align: "right", render: (_, p) => decimal(metrics.get(p.client)?.mae) },
    { title: "RMSE · 圈", align: "right", render: (_, p) => decimal(metrics.get(p.client)?.rmse) },
    { title: "MAPE", align: "right", render: (_, p) => `${decimal(metrics.get(p.client)?.mape)}%` },
  ]
  if (config.mc_samples)
    results.push({
      title: "区间覆盖",
      align: "right",
      render: (_, p) => `${decimal(metrics.get(p.client)?.coverage)}%`,
    })
  return (
    <>
      <div className="run-row report-heading">
        <h2>联邦模拟 · {aggregation(config)}</h2>
        <span className="context">每次本地训练 {config.local_epochs} 轮 · 全员参与</span>
        <span className="spacer" />
        {!!run.epoch && (
          <Select
            aria-label="查看聚合轮次"
            value={round}
            style={{ width: 173 }}
            showSearch={{ optionFilterProp: "label" }}
            options={[...run.history].reverse().map((e) => ({
              value: e.epoch,
              label: `第 ${e.epoch} 轮${e.epoch === run.bestEpoch ? " · 验证最佳" : e.epoch === run.epoch ? " · 最新" : ""}`,
            }))}
            onChange={(value) => setChosen(value ?? undefined)}
          />
        )}
      </div>
      <Table<Participant>
        rowKey="client"
        columns={progress}
        dataSource={run.clients}
        size="small"
        scroll={{ x: 1070 }}
        pagination={false}
      />
      <p className="fine-print">
        本地指标取各客户端末次训练，损失按实验配置计算。全局指标由聚合后的模型在各客户端分别计算，MAE
        单位为圈。按训练电芯数聚合模型，有验证样本时按验证电芯数汇总误差，测试组只报告误差，不参与聚合或权重选择。未提供的指标显示为横线。
      </p>
      {run.metrics && (
        <>
          <div className="run-row report-heading">
            <h2>
              {run.bestEpoch ? "验证最佳" : "末轮"}全局模型 · 第 {run.bestEpoch ?? run.epoch} 轮
            </h2>
            <span className="context">
              {run.counts.test} 块测试电芯 · 整体 MAE {decimal(run.metrics.mae)} 圈
            </span>
          </div>
          <Table<Participant>
            rowKey="client"
            columns={results}
            dataSource={run.clients}
            size="small"
            scroll={{ x: 715 }}
            pagination={false}
          />
        </>
      )}
      <p className="fine-print">
        Flower {run.environment.versions?.flower} · 单机{run.environment.gpu ? " GPU " : " CPU "}
        顺序模拟。仅共享训练集标签的均值和标准差进行标准化。未使用安全聚合或差分隐私。
      </p>
    </>
  )
}
