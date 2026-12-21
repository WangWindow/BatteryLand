import { Alert, Button, Empty, Select, Tabs, Tooltip } from "antd"
import { Download } from "lucide-react"
import { useDeferredValue, useMemo, useRef, useState } from "react"
import type { FeatureProfile, StudyReport } from "../../../contracts/http/studies"
import { csv, download } from "../../ui/download"
import { count } from "../../ui/format"
import { Distributions } from "./Distributions"
import { featureName, groupLabels, number, percent } from "./format"
import { type OpenPoint, Projection } from "./Projection"
import { StudySearch, StudyTable } from "./StudyTable"

function Summary({ data }: { data: StudyReport }) {
  const labels = groupLabels(data.groups)
  const model = data.model
  const [search, setSearch] = useState("")
  const query = useDeferredValue(search).trim().toLowerCase()
  const pairs = query
    ? data.pairs.filter((p) =>
        [labels[p.source], labels[p.target], ...p.top, ...p.top.map(featureName)].some((v) =>
          v?.toLowerCase().includes(query),
        ),
      )
    : data.pairs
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
      {data.warnings.length > 0 && (
        <details className="study-notes">
          <summary>分析记录 · {count(data.warnings.length)}</summary>
          {data.warnings.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </details>
      )}
      <StudyTable
        rowKey="key"
        dataSource={data.groups}
        minWidth={685}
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
          <StudyTable
            rowKey="target"
            dataSource={model.similarities}
            minWidth={590}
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
          <div className="study-row">
            <h2>数据集两两比较</h2>
            <span className="context">{count(pairs.length)} 组</span>
            <span className="spacer" />
            {data.pairs.length > 1 && <StudySearch label="搜索分组或主要特征" value={search} onChange={setSearch} />}
          </div>
          <StudyTable
            rowKey={(pair) => pair.source + pair.target}
            dataSource={pairs}
            minWidth={685}
            filter={query}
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
              <StudyTable
                minWidth={390}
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
  const [search, setSearch] = useState("")
  const query = useDeferredValue(search).trim().toLowerCase()
  const rows = useMemo(
    () => (data.model?.matches ?? []).map((match, index) => ({ ...match, key: index })),
    [data.model],
  )
  const items = query
    ? rows.filter((m) =>
        [m.targetCell, m.sourceCell, labels[m.target], labels[m.source]].some((v) => v?.toLowerCase().includes(query)),
      )
    : rows
  return (
    <>
      <div className="study-row">
        <StudySearch label="搜索电池或分组" value={search} onChange={setSearch} />
        <span className="context">
          {count(items.length)} / {count(rows.length)} 块
        </span>
        <span className="spacer" />
        <Button
          icon={<Download size={14} />}
          size="small"
          disabled={!items.length}
          onClick={() =>
            download(
              "nearest.csv",
              csv(items.map(({ key: _key, ...i }) => ({ ...i, target: labels[i.target], source: labels[i.source] }))),
              "text/csv",
            )
          }
        >
          下载匹配表
        </Button>
      </div>
      <StudyTable
        dataSource={items}
        minWidth={640}
        filter={query}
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
  dark,
  onExclude,
}: {
  data: StudyReport
  dark: boolean
  onExclude: (excluded: string[]) => void
}) {
  const [search, setSearch] = useState("")
  const [group, setGroup] = useState("")
  const [selected, setSelected] = useState<string[]>([])
  const [feature, setFeature] = useState("")
  const query = search.trim().toLowerCase()
  const items = data.features.filter(
    (item) =>
      (!group || item.group === group) &&
      (!query || `${featureName(item.name)} ${item.name}`.toLowerCase().includes(query)),
  )
  const groups = Array.from(new Set(data.features.map((i) => i.group)))
  const current = feature ? (items.find((item) => item.name === feature) ?? items[0]) : undefined
  const panel = useRef<HTMLDivElement>(null)
  function show(name: string) {
    setFeature(name)
    requestAnimationFrame(() => panel.current?.scrollIntoView({ block: "nearest" }))
  }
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
        <StudySearch label="搜索特征名称或字段" value={search} onChange={setSearch} />
        <span className="context">
          {count(items.length)} / {count(data.features.length)} 项
        </span>
        <span className="spacer" />
        {selected.length > 0 && (
          <>
            <Button type="link" onClick={() => setSelected([])}>
              取消勾选
            </Button>
            <Button onClick={() => onExclude(selected)}>排除 {count(selected.length)} 项并配置</Button>
          </>
        )}
        <Button
          disabled={!items.length}
          aria-expanded={!!current}
          onClick={() => (current ? setFeature("") : show(items[0]?.name ?? ""))}
        >
          {current ? "收起分布" : "单特征分布"}
        </Button>
        <Button disabled={!items.length} icon={<Download size={14} />} onClick={exportRows}>
          下载差异表
        </Button>
      </div>
      <div className={current ? "study-comparison with-distribution" : "study-comparison"}>
        <StudyTable<FeatureProfile>
          rowKey="name"
          minWidth={760}
          filter={JSON.stringify([group, query])}
          dataSource={items}
          rowClassName={(item) => (item.name === current?.name ? "study-selected" : "")}
          rowSelection={{
            selectedRowKeys: selected,
            preserveSelectedRowKeys: true,
            fixed: true,
            onChange: (keys) => setSelected(keys.map(String)),
          }}
          columns={[
            {
              title: "特征名称",
              width: 168,
              fixed: "start",
              render: (_, f) => (
                <button
                  type="button"
                  className="link"
                  title={f.name}
                  aria-pressed={f.name === current?.name}
                  onClick={() => show(f.name)}
                >
                  {featureName(f.name)}
                </button>
              ),
            },
            {
              title: "归一化距离",
              width: 108,
              dataIndex: "importance",
              render: number,
              sorter: (a, b) => (a.importance ?? -1) - (b.importance ?? -1),
            },
            {
              title: <Tooltip title="标准化均值差，目标域均值减源域均值后除以合并标准差">SMD</Tooltip>,
              dataIndex: "smd",
              render: number,
              sorter: (a, b) => (a.smd ?? 0) - (b.smd ?? 0),
            },
            ...(["source", "target"] as const).map((side) => ({
              title: `${side === "source" ? "源域" : "目标域"} Mean ± Std`,
              key: side,
              width: 136,
              render: (_: unknown, f: FeatureProfile) =>
                f[side] ? `${number(f[side].mean)} ± ${number(f[side].std)}` : "—",
            })),
            { title: "样本（源/目标）", width: 108, render: (_, f) => `${f.source?.n ?? 0} / ${f.target?.n ?? 0}` },
          ]}
        />
        {current && (
          <div className="study-distribution" ref={panel}>
            <Distributions data={data} features={items} item={current} onChange={setFeature} dark={dark} />
          </div>
        )}
      </div>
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
  return (
    <Tabs
      items={[
        { key: "summary", label: "数据概览", children: <Summary data={data} /> },
        {
          key: "projection",
          label: "特征空间",
          children: data.points.length ? (
            <Projection data={data} dark={dark} onPreview={onPreview} />
          ) : data.warnings.length ? (
            <Alert type="warning" title={data.warnings.join(" ")} />
          ) : (
            <Empty description="无可投影的样本" />
          ),
        },
        data.model
          ? { key: "nearest", label: "最近邻", children: <Neighbors data={data} /> }
          : { key: "diff", label: "特征差异与分布", children: <Diff data={data} dark={dark} onExclude={onExclude} /> },
      ]}
    />
  )
}
