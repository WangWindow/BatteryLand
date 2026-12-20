import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Segmented, Spin, Table } from "antd"
import { Download } from "lucide-react"
import { useMemo } from "react"
import type { DatasetAttributes, DatasetVersion, Role } from "../../../contracts/http/datasets"
import { request } from "../../api/http"
import { csv, download } from "../../ui/download"
import { count, decimal, downloadPrefix } from "../../ui/format"
import { roleLabels } from "./labels"
import type { Row } from "./members"

export type Scope = Role | "all"
const scopes: Scope[] = ["all", "train", "validation", "test", "excluded"]
const label = (scope: Scope) => (scope === "all" ? "全部纳入" : roleLabels[scope])
type Field = string | number | undefined | null

function summarize(members: Row[], attributes: DatasetAttributes) {
  const values = members.map((row) => {
    const meta = attributes[row.digest]
    return {
      来源目录: row.sourceName,
      数据分组: row.group,
      正极材料: meta?.cathode,
      负极材料: meta?.anode,
      电解质: meta?.electrolyte,
      形态: meta?.formFactor,
      "标称容量 (Ah)": row.nominalAh,
      "最低电压 (V)": meta?.minVoltageV,
      "最高电压 (V)": meta?.maxVoltageV,
      "充电倍率 (C)": meta?.chargeRates.join(" / "),
      "放电倍率 (C)": meta?.dischargeRates.join(" / "),
      "SOC 起点": meta?.socInterval?.[0],
      "SOC 终点": meta?.socInterval?.[1],
      "EOL (圈)": row.cycles,
      循环记录数: row.records,
      采样点数: row.points,
      信号核验标记数: row.problems,
    } satisfies Record<string, Field>
  })
  const fields = Object.keys(values[0] ?? {}) as (keyof (typeof values)[number])[]
  return fields.map((field) => {
    const list = values.map((r) => r[field]).filter((x) => x !== null && x !== undefined && x !== "")
    const valid = list.length,
      missing = members.length - valid
    let distribution = "—",
      mean: number | null = null
    if (valid && list.every((x) => typeof x === "number")) {
      let min = Infinity,
        max = -Infinity
      mean = 0
      for (const value of list) {
        min = Math.min(min, value)
        max = Math.max(max, value)
        mean += value / valid
      }
      distribution = min === max ? decimal(min) : `${decimal(min)} – ${decimal(max)}`
    } else if (valid) {
      const totals = new Map<string, number>()
      for (const v of list) {
        const name = String(v)
        totals.set(name, (totals.get(name) ?? 0) + 1)
      }
      distribution = Array.from(totals)
        .sort((a, b) => b[1] - a[1])
        .map(([name, n]) => `${name} × ${count(n)}`)
        .join(" · ")
    }
    return { field, distribution, mean, valid, missing }
  })
}

export function AttributeStats({
  version,
  rows,
  scope,
  onChange,
}: {
  version: DatasetVersion
  rows: Row[]
  scope: Scope
  onChange: (scope: Scope) => void
}) {
  const fields = useQuery({
    queryKey: ["dataset", version.id, "attributes"],
    queryFn: ({ signal }) => request<DatasetAttributes>(`datasets/${version.id}/attributes`, { signal }),
    staleTime: Infinity,
  })
  const groups = useMemo(
    () =>
      new Map(
        scopes.map((key) => [
          key,
          rows.filter((r) => (key === "all" ? r.assignment.role !== "excluded" : r.assignment.role === key)),
        ]),
      ),
    [rows],
  )
  const selected = groups.get(scope) ?? []
  const totals = useMemo(() => (fields.data ? summarize(selected, fields.data) : []), [selected, fields.data])
  if (fields.error)
    return (
      <Alert
        type="error"
        title={fields.error.message}
        action={<Button onClick={() => void fields.refetch()}>重试</Button>}
      />
    )
  if (!fields.data) return <Spin />
  return (
    <>
      <div className="split-bar">
        <Segmented<Scope>
          size="small"
          aria-label="统计范围"
          value={scope}
          onChange={onChange}
          options={scopes.map((value) => ({
            value,
            label: `${label(value)} ${count(groups.get(value)?.length ?? 0)}`,
          }))}
        />
        <span className="spacer" />
        <Button
          icon={<Download size={14} />}
          size="small"
          disabled={!totals.length}
          onClick={() => download(`${downloadPrefix(version)}-${scope}.csv`, csv(totals), "text/csv")}
        >
          导出统计
        </Button>
      </div>
      <p className="fine-print">
        当前范围 {count(selected.length)} 块电池。均值只统计有数值的成员。下方成员表同步切换分组。
      </p>
      <Table
        rowKey="field"
        size="small"
        pagination={false}
        dataSource={totals}
        scroll={{ x: 580 }}
        locale={{ emptyText: "该组没有电池" }}
        columns={[
          { title: "属性", width: 132, dataIndex: "field" },
          {
            title: "分布或范围",
            dataIndex: "distribution",
            render: (v) => <div className="attribute-values">{v}</div>,
          },
          { title: "均值", width: 100, align: "right", render: (_, s) => decimal(s.mean) },
          { title: "有效", width: 70, align: "right", render: (_, s) => count(s.valid) },
          { title: "缺失", width: 70, align: "right", render: (_, s) => count(s.missing) },
        ]}
      />
    </>
  )
}
