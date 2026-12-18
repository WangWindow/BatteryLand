import { Alert, Button, Empty, Select, Table, Tabs } from "antd"
import { Download } from "lucide-react"
import { useState } from "react"
import type { FeatureProfile, StudyReport } from "../../../contracts/http/studies"
import { csv, download } from "../../ui/download"
import { count } from "../../ui/format"
import { Distributions } from "./Distributions"
import { featureName, groupLabels, number, percent } from "./format"
import { type OpenPoint, Projection } from "./Projection"

function Summary({ data }: { data: StudyReport }) {
  const labels = groupLabels(data.groups)
  const model = data.model
  return (
    <>
      <div className="study-metrics">
        {[
          ["电池数", count(data.groups.reduce((sum, g) => sum + g.cells, 0))],
          ["样本数", count(data.samples)],
          [model ? "原始维度" : "参与比较的特征", count(data.dimensions)],
          [model ? "池化后维度" : "已剔除特征", count(model?.pool ?? data.dropped.length)],
        ].map(([title, value]) => (
          <div key={title}>
            <span className="context">{title}</span>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <Table
        size="small"
        pagination={false}
        rowKey="key"
        dataSource={data.groups}
        scroll={{ x: 685 }}
        columns={[
          { title: "域", dataIndex: "source", render: (v: boolean) => (v ? "源域" : "目标域") },
          { title: "分组", dataIndex: "name" },
          { title: "电池", dataIndex: "cells", render: count },
          { title: model ? "完整窗口" : "提取循环", dataIndex: "cycles", render: count },
          { title: "样本", dataIndex: "samples", render: count },
          { title: "额定容量中位数 (Ah)", dataIndex: "nominal", render: number },
          { title: "温度覆盖", dataIndex: "temperature", render: percent, hidden: !!model },
        ]}
      />
      {model ? (
        <div className="study-subsection">
          <h2>目标域与源域的接近程度</h2>
          <p className="context">
            每块电池对有效窗口取均值，用池化后的表示计算余弦距离，越小表示方向越接近。源域电池间最近邻距离的 95%
            分位数为 {number(model.threshold)}，超过它的目标电池计入参考范围外。
          </p>
          <Table
            size="small"
            rowKey="target"
            pagination={false}
            dataSource={model.similarities}
            scroll={{ x: 590 }}
            columns={[
              { title: "目标域", dataIndex: "target", render: (id: string) => labels[id] },
              { title: "有效电池", dataIndex: "count" },
              { title: "质心距离", dataIndex: "distance", render: number },
              { title: "平均最近邻距离", dataIndex: "nearest", render: number },
              { title: "参考范围外", dataIndex: "outside", render: percent },
            ]}
          />
          <p className="context">
            实际预降维至 {model.pca} 维。
            {model.perplexity !== null && `t-SNE 困惑度为 ${number(model.perplexity)}。`}
          </p>
        </div>
      ) : (
        <>
          <h2>数据集两两比较</h2>
          <Table
            size="small"
            rowKey={(pair) => pair.source + pair.target}
            dataSource={data.pairs}
            scroll={{ x: 685 }}
            pagination={{ pageSize: 8, hideOnSinglePage: true, showSizeChanger: false }}
            columns={[
              { title: "源域组", dataIndex: "source", render: (id: string) => labels[id] },
              { title: "目标域组", dataIndex: "target", render: (id: string) => labels[id] },
              {
                title: "平均距离",
                dataIndex: "distance",
                render: number,
                sorter: (a, b) => (a.distance ?? -1) - (b.distance ?? -1),
              },
              { title: "特征数", dataIndex: "features" },
              {
                title: "主要贡献特征",
                dataIndex: "top",
                render: (items: string[]) => items.map(featureName).join("、") || "—",
              },
            ]}
          />
          <p className="context">
            单项距离采用一维 Wasserstein
            距离除以两组样本合并后的标准差。任一组有效样本不足两条或合并标准差为零时，该项不参与平均。
          </p>
          {!!data.dropped.length && (
            <details>
              <summary>被剔除的特征 · {data.dropped.length}</summary>
              <Table
                size="small"
                pagination={false}
                dataSource={data.dropped}
                rowKey="name"
                columns={[
                  { title: "特征", dataIndex: "name", render: featureName },
                  { title: "原因", dataIndex: "reason" },
                ]}
              />
            </details>
          )}
        </>
      )}
    </>
  )
}

function Neighbors({ data }: { data: StudyReport }) {
  const labels = groupLabels(data.groups)
  const items = data.model?.matches ?? []
  return (
    <>
      <div className="study-row">
        <h2>每块目标电池的源域最近邻</h2>
        <span className="spacer" />
        <Button
          icon={<Download size={14} />}
          size="small"
          disabled={!items.length}
          onClick={() =>
            download(
              "nearest.csv",
              csv(items.map((i) => ({ ...i, target: labels[i.target], source: labels[i.source] }))),
              "text/csv",
            )
          }
        >
          下载匹配表
        </Button>
      </div>
      <Table
        size="small"
        rowKey={(_, i) => String(i)}
        dataSource={items}
        scroll={{ x: 700 }}
        pagination={{ pageSize: 15, hideOnSinglePage: true, showSizeChanger: false }}
        columns={[
          {
            title: "目标电池",
            render: (_, i) => (
              <>
                {i.targetCell}
                <div className="context">{labels[i.target]}</div>
              </>
            ),
          },
          {
            title: "源域最近邻",
            render: (_, i) => (
              <>
                {i.sourceCell}
                <div className="context">{labels[i.source]}</div>
              </>
            ),
          },
          { title: "余弦距离", dataIndex: "distance", render: number, sorter: (a, b) => a.distance - b.distance },
          {
            title: "超出参考范围",
            dataIndex: "outside",
            render: (v: boolean | null) => (v === null ? "—" : v ? "是" : "否"),
          },
        ]}
      />
    </>
  )
}

function Diff({
  data,
  onFeature,
  onExclude,
}: {
  data: StudyReport
  onFeature: (name: string) => void
  onExclude: (excluded: string[]) => void
}) {
  const [group, setGroup] = useState("")
  const [selected, setSelected] = useState<string[]>([])
  const items = data.features.filter((item) => !group || item.group === group)
  const groups = Array.from(new Set(data.features.map((i) => i.group)))
  function exportRows() {
    download(
      "physical-shift.csv",
      csv(
        items.map((f) => ({
          feature: f.name,
          name: featureName(f.name),
          group: f.group,
          normalized_wasserstein: f.importance,
          smd: f.smd,
          target_minus_source: f.delta,
          source_mean: f.source?.mean,
          target_mean: f.target?.mean,
          source_std: f.source?.std,
          target_std: f.target?.std,
          n_source: f.source?.n,
          n_target: f.target?.n,
        })),
      ),
      "text/csv",
    )
  }
  return (
    <>
      <div className="study-row">
        <Select
          aria-label="特征分组"
          value={group}
          options={["", ...groups].map((value) => ({ value, label: value || "全部特征组" }))}
          onChange={setGroup}
        />
        <span className="context">{items.length} 项</span>
        <span className="spacer" />
        <Button disabled={!selected.length} onClick={() => onExclude(selected)}>
          排除所选 {selected.length} 项后重新配置
        </Button>
        <Button disabled={!items.length} icon={<Download size={14} />} onClick={exportRows}>
          下载差异表
        </Button>
      </div>
      <p className="context">
        点击特征查看分布。标准化均值差按目标均值减源均值，再除以合并标准差计算。每组需至少两个有效样本。
      </p>
      <Table<FeatureProfile>
        size="small"
        rowKey="name"
        dataSource={items}
        rowSelection={{
          selectedRowKeys: selected,
          preserveSelectedRowKeys: true,
          onChange: (keys) => setSelected(keys.map(String)),
        }}
        pagination={{ pageSize: 12, hideOnSinglePage: true, showSizeChanger: false }}
        scroll={{ x: 850 }}
        columns={[
          {
            title: "特征名称",
            width: 202,
            render: (_, f) => (
              <button type="button" className="link" title={f.name} onClick={() => onFeature(f.name)}>
                {featureName(f.name)}
              </button>
            ),
          },
          {
            title: "归一化距离",
            dataIndex: "importance",
            render: number,
            sorter: (a, b) => (a.importance ?? -1) - (b.importance ?? -1),
          },
          { title: "标准化均值差", dataIndex: "smd", render: number, sorter: (a, b) => (a.smd ?? 0) - (b.smd ?? 0) },
          { title: "源域均值", dataIndex: ["source", "mean"], render: number },
          { title: "目标域均值", dataIndex: ["target", "mean"], render: number },
          { title: "源域标准差", dataIndex: ["source", "std"], render: number },
          { title: "目标域标准差", dataIndex: ["target", "std"], render: number },
          { title: "样本数（源/目标）", render: (_, f) => `${f.source?.n ?? 0} / ${f.target?.n ?? 0}` },
        ]}
      />
    </>
  )
}

export default function Report({
  data,
  dark,
  onPreview,
  onExclude,
}: {
  data: StudyReport
  dark: boolean
  onPreview: OpenPoint
  onExclude: (names: string[]) => void
}) {
  const [tab, setTab] = useState("summary")
  const [selected, setSelected] = useState("")
  const select = (name: string) => {
    setSelected(name)
    setTab("distribution")
  }
  const plots = data.model
    ? [{ key: "nearest", label: "最近邻", children: <Neighbors data={data} /> }]
    : [
        { key: "diff", label: "特征差异", children: <Diff data={data} onFeature={select} onExclude={onExclude} /> },
        {
          key: "distribution",
          label: "单特征分布",
          children: <Distributions data={data} selected={selected} onChange={setSelected} dark={dark} />,
        },
      ]
  return (
    <>
      {!!data.warnings.length && <Alert type="warning" title={data.warnings.join(" ")} />}
      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          { key: "summary", label: "数据概览", children: <Summary data={data} /> },
          {
            key: "projection",
            label: "特征空间",
            children: data.points.length ? (
              <Projection data={data} dark={dark} onPreview={onPreview} />
            ) : (
              <Empty description="无可投影的样本" />
            ),
          },
          ...plots,
        ]}
      />
    </>
  )
}
