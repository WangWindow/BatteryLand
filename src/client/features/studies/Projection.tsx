import { App, Button, Empty, Segmented } from "antd"
import { useMemo, useState } from "react"
import type { IndexedFile } from "../../../contracts/http/data"
import type { StudyReport } from "../../../contracts/http/studies"
import { request } from "../../api/http"
import Scatter from "../../charts/Scatter"
import { seriesStyle } from "../../charts/series"
import { count } from "../../ui/format"
import { featureName, number, percent } from "./format"
import { StudySearch, StudyTable } from "./StudyTable"

export type OpenPoint = (sourceId: string, file: IndexedFile, cycle: number | undefined, digest: string) => void
export function Projection({ data, dark, onPreview }: { data: StudyReport; dark: boolean; onPreview: OpenPoint }) {
  const { message } = App.useApp()
  const [search, setSearch] = useState("")
  const query = search.trim().toLowerCase()
  const [mode, setMode] = useState("按域")
  const [revision, setRevision] = useState(0)
  const [opening, setOpening] = useState(false)
  const prefix = data.method === "tsne" ? "t-SNE" : "PC"
  const series = useMemo(() => {
    const source = new Set(data.groups.filter((g) => g.source).map((g) => g.key))
    const items =
      mode === "按域"
        ? ["源域", "目标域"].map((name, i) => ({ name, select: (key: string) => source.has(key) === (i === 0) }))
        : data.groups.map((g) => ({
            name: (g.source ? "源 · " : "目标 · ") + g.name,
            select: (key: string) => key === g.key,
          }))
    return items.map(({ name, select }) => ({
      name,
      points: data.points.flatMap((p, i) =>
        select(p.group)
          ? [{ key: String(i), name: p.cell + (p.cycle !== null ? ` · 循环 ${p.cycle}` : ""), x: p.x, y: p.y }]
          : [],
      ),
    }))
  }, [data, mode])
  async function open(key: string) {
    const point = data.points[Number(key)]
    if (!point || opening) return
    setOpening(true)
    try {
      const file = await request<IndexedFile>(`sources/${point.sourceId}/files/${point.file}`)
      onPreview(point.sourceId, file, point.position === null ? undefined : point.position - 1, point.digest)
    } catch (error) {
      message.error((error as Error).message)
    } finally {
      setOpening(false)
    }
  }
  if (!data.points.length) return <Empty description="缺少可投影的有效样本，请查看数据概览的诊断说明。" />
  return (
    <>
      <div className="study-row">
        <Segmented size="small" options={["按域", "按分组"]} value={mode} onChange={setMode} />
        <span>
          展示 {count(data.points.length)} / {count(data.samples)} 个样本
        </span>
        <span className="spacer" />
        <Button size="small" onClick={() => setRevision(revision + 1)}>
          重置视图
        </Button>
      </div>
      <div className="study-legend">
        {series.map((s, i) => (
          <span key={s.name} style={{ color: seriesStyle(i, dark).color }}>
            {seriesStyle(i, dark).glyph} {s.name}
          </span>
        ))}
      </div>
      <Scatter
        key={revision}
        className="study-plot"
        dark={dark}
        series={series}
        label="联合降维图"
        axis={`${prefix} 1`}
        coordinates={prefix}
        onPick={open}
      />
      <p className="context">
        Ctrl + 滚轮缩放，拖动平移，单击样本查看电池曲线。
        {data.method === "pca"
          ? `主成分解释方差为 ${data.explained.map(percent).join("、")}。`
          : "t-SNE 主要展示局部邻近关系，跨簇距离不代表原始模型距离。"}
      </p>
      {!!data.features.length && (
        <>
          <div className="study-row">
            <h2>主成分载荷</h2>
            <span className="spacer" />
            <StudySearch label="搜索特征名称或字段" value={search} onChange={setSearch} />
          </div>
          <StudyTable
            rowKey="name"
            minWidth={400}
            filter={query}
            dataSource={data.features.filter((item) =>
              `${featureName(item.name)} ${item.name}`.toLowerCase().includes(query),
            )}
            columns={[
              { title: "特征", dataIndex: "name", render: featureName },
              ...[0, 1].map((i) => ({
                title: `PC ${i + 1}`,
                key: `p${i}`,
                render: (_: unknown, item: (typeof data.features)[number]) => number(item.loading[i]),
                sorter: (a: (typeof data.features)[number], b: (typeof data.features)[number]) =>
                  Math.abs(a.loading[i] ?? 0) - Math.abs(b.loading[i] ?? 0),
              })),
            ]}
          />
        </>
      )}
    </>
  )
}
