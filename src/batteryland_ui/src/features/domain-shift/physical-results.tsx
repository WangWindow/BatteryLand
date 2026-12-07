import { useQuery } from "@tanstack/react-query"
import { ChevronDown, Download } from "lucide-react"
import { useState } from "react"
import { api } from "../../api/client"
import type { DomainShiftAnalysis, DomainShiftConfig, DomainShiftDistribution } from "../../api/types"
import { ChartView, type ViewChart } from "../../components/chart-view"
import { Empty, ErrorNotice, Loading } from "../../components/common"
import { Button } from "../../components/ui/button"
import { Checkbox } from "../../components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../components/ui/collapsible"
import { Field, FieldError, FieldLabel } from "../../components/ui/field"
import { Input } from "../../components/ui/input"
import { NativeSelect, NativeSelectOption } from "../../components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table"
import { cn } from "../../lib/utils"

/** Fixed-digits number cell; "—" for missing or non-finite values. */
export const fixedNumber = (value: number | null | undefined, digits = 3) =>
  value === null || value === undefined || !Number.isFinite(value) ? "—" : value.toFixed(digits)

export function downloadShiftCsv(rows: DomainShiftAnalysis["shift"]) {
  const header = [
    "特征名称",
    "特征分组",
    "源域均值",
    "目标域均值",
    "源域标准差",
    "目标域标准差",
    "归一化Wasserstein距离",
    "标准化均值差(SMD)",
    "源域样本数",
    "目标域样本数",
  ]
  const csvCell = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`
  const lines = rows.map((row) =>
    [
      row.feature,
      row.group,
      row.source_mean,
      row.target_mean,
      row.source_std,
      row.target_std,
      row.wd_norm,
      row.smd,
      row.n_source,
      row.n_target,
    ]
      .map(csvCell)
      .join(","),
  )
  const blob = new Blob(["\ufeff", [header.map(csvCell).join(","), ...lines].join("\n")], {
    type: "text/csv;charset=utf-8",
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = `电池域差异表-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export function pcaChart(result: DomainShiftAnalysis, colorBy: "dataset" | "domain"): ViewChart {
  const datasets = new Map<string, DomainShiftAnalysis["pca"]["points"]>()
  for (const point of result.pca.points) {
    const key = colorBy === "dataset" ? point.dataset_name : point.domain
    const values = datasets.get(key) ?? []
    values.push(point)
    datasets.set(key, values)
  }
  const variance = result.pca.explained_variance
  return {
    id: "domain-pca",
    title: `PCA：PC1 ${((variance[0] ?? 0) * 100).toFixed(1)}%，PC2 ${((variance[1] ?? 0) * 100).toFixed(1)}%`,
    kind: "scatter",
    x_axis: { label: "PC1", value_type: "number", unit: null },
    y_axis: { label: "PC2", value_type: "number", unit: null },
    series: [...datasets].map(([label, values]) => ({
      id: label,
      label,
      points: values.map((point) => ({ x: point.pc1, y: point.pc2 })),
    })),
    legendRight: true,
    pointSize: 5,
    warnings: [],
  }
}

export function shiftChart(result: DomainShiftAnalysis): ViewChart {
  const rows = result.shift.slice(0, 15)
  const colors: Record<string, string> = {
    电压统计: "#0969da",
    温度: "#79c0ff",
    "倍率(C-rate)": "#ff3333",
    电压曲线形状: "#ff9da4",
    内阻: "#2cb1a1",
  }
  const groups = [...new Set(rows.map((row) => row.group))]
  return {
    id: "domain-shift-ranking",
    title: "整体：全部源域 vs 全部目标域",
    kind: "bar",
    x_axis: { label: "", value_type: "category", unit: null },
    y_axis: { label: "归一化 Wasserstein 距离", value_type: "number", unit: null },
    series: groups.map((group) => ({
      id: group,
      label: group,
      color: colors[group],
      points: rows.filter((row) => row.group === group).map((row) => ({ x: row.feature, y: row.wd_norm })),
    })),
    categories: rows.map((row) => row.feature),
    horizontal: true,
    legendRight: true,
    overlapBars: true,
    warnings: [],
  }
}

function distributionChart(result: DomainShiftDistribution): ViewChart {
  return {
    id: `distribution-${result.feature}`,
    title: `${result.feature} 分布`,
    kind: "bar",
    x_axis: { label: result.feature, value_type: "number", unit: null },
    y_axis: { label: "样本数", value_type: "number", unit: null },
    series: result.series.map((series) => ({
      id: series.key,
      label: series.label,
      points: series.points,
    })),
    legendRight: true,
    warnings: [],
  }
}

function distributionBoxChart(result: DomainShiftDistribution): ViewChart {
  return {
    id: `distribution-box-${result.feature}`,
    title: `${result.feature} 箱线图`,
    kind: "boxplot",
    x_axis: { label: "数据集", value_type: "category", unit: null },
    y_axis: { label: result.feature, value_type: "number", unit: null },
    series: result.box_statistics.map((row) => ({
      id: row.key,
      label: row.label,
      points: [],
      box: [row.min, row.q1, row.median, row.q3, row.max],
    })),
    staticLegendTopRight: true,
    warnings: [],
  }
}

export function ChartBox({ chart }: { chart: ViewChart }) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-card p-4">
      <ChartView chart={chart} />
    </div>
  )
}

export function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-card px-3.5 py-3">
      <span className="block text-xs text-muted-foreground">{label}</span>
      <strong className="mt-1 block text-lg font-semibold tabular-nums">{value.toLocaleString()}</strong>
    </div>
  )
}

/** 数据概览 tab: summary metrics, per-dataset table and dropped features. */
export function PhysicalOverview({ result }: { result: DomainShiftAnalysis }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Metric label="源域数据集" value={result.summary.source_count} />
        <Metric label="目标域数据集" value={result.summary.target_count} />
        <Metric label="参与比较的特征" value={result.summary.feature_count} />
        <Metric label={`分析样本（${result.summary.sample_unit}）`} value={result.summary.sample_count} />
      </div>
      <div className="overflow-hidden rounded-lg border border-border">
        <Table className="min-w-[760px]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {["数据集", "域", "电池数", "分析样本", "提取循环", "额定容量 Ah", "温度覆盖"].map((label) => (
                <TableHead key={label} className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                  {label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {result.datasets.map((row) => (
              <TableRow key={row.source_id}>
                <TableCell className="px-3 py-2">{row.name}</TableCell>
                <TableCell className="px-3 py-2">{row.domain}</TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">{row.cells}</TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">{row.samples}</TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">{row.extracted_cycles}</TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">
                  {row.nominal_capacity_range}
                </TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">
                  {row.temperature_coverage == null ? "—" : `${(row.temperature_coverage * 100).toFixed(1)}%`}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">
        温度覆盖低、额定容量差异大的数据集，其分布差异也可能受测量方式影响。
      </p>
      <Collapsible>
        <CollapsibleTrigger className="group inline-flex items-center gap-1 text-sm font-medium hover:text-primary">
          <ChevronDown
            className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
            aria-hidden="true"
          />
          被剔除的特征（{result.dropped_features.length}）
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3">
          <div className="overflow-hidden rounded-lg border border-border">
            <Table className="min-w-[520px]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">特征</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">原因</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.dropped_features.map((row) => (
                  <TableRow key={row.feature}>
                    <TableCell className="px-3 py-2 font-mono text-xs">{row.feature}</TableCell>
                    <TableCell className="px-3 py-2 text-xs text-muted-foreground">{row.reason}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

/** 特征空间 tab: PCA scatter with a dataset/domain coloring control plus loadings. */
export function PhysicalSpace({ result }: { result: DomainShiftAnalysis }) {
  const [colorBy, setColorBy] = useState<"dataset" | "domain">("dataset")
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field className="w-52">
          <FieldLabel htmlFor="ds-color-by">PCA 着色</FieldLabel>
          <NativeSelect
            id="ds-color-by"
            aria-label="PCA 着色"
            className="w-full"
            value={colorBy}
            onChange={(event) => setColorBy(event.target.value as "dataset" | "domain")}
          >
            <NativeSelectOption value="dataset">按数据集</NativeSelectOption>
            <NativeSelectOption value="domain">按源域 / 目标域</NativeSelectOption>
          </NativeSelect>
        </Field>
      </div>
      <ChartBox chart={pcaChart(result, colorBy)} />
      <div className="grid gap-4 md:grid-cols-2">
        {Object.entries(result.pca.loadings).map(([component, rows]) => (
          <section key={component} className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">{component} 主要贡献特征</h3>
            <div className="overflow-hidden rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">特征</TableHead>
                    <TableHead className="h-9 bg-muted/40 px-3 text-right text-xs text-muted-foreground">
                      载荷
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.feature}>
                      <TableCell className="px-3 py-2 font-mono text-xs">{row.feature}</TableCell>
                      <TableCell className="px-3 py-2 text-right tabular-nums">
                        {fixedNumber(row.loading, 4)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

/** 特征差异 tab: distance ranking chart, full shift table and pairwise distances. */
export function PhysicalShift({ result }: { result: DomainShiftAnalysis }) {
  return (
    <div className="flex flex-col gap-4">
      {result.shift.length > 0 ? <ChartBox chart={shiftChart(result)} /> : <Empty title="暂无可比较的特征" />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">特征差异明细</h3>
        <Button variant="outline" size="sm" onClick={() => downloadShiftCsv(result.shift)}>
          <Download aria-hidden="true" />
          下载差异表 CSV
        </Button>
      </div>
      <div className="overflow-hidden rounded-lg border border-border">
        <Table className="min-w-[1180px]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {[
                "特征名称",
                "特征分组",
                "源域均值",
                "目标域均值",
                "源域标准差",
                "目标域标准差",
                "归一化距离",
                "标准化均值差",
                "源域样本数",
                "目标域样本数",
              ].map((label, index) => (
                <TableHead
                  key={label}
                  className={cn(
                    "h-9 bg-muted/40 px-3 text-xs text-muted-foreground",
                    index >= 2 && "text-right",
                  )}
                >
                  {label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {result.shift.map((row) => (
              <TableRow key={row.feature}>
                <TableCell className="px-3 py-2 font-mono text-xs">{row.feature}</TableCell>
                <TableCell className="px-3 py-2 text-xs text-muted-foreground">{row.group}</TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">
                  {fixedNumber(row.source_mean, 4)}
                </TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">
                  {fixedNumber(row.target_mean, 4)}
                </TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">
                  {fixedNumber(row.source_std, 4)}
                </TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">
                  {fixedNumber(row.target_std, 4)}
                </TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">
                  {fixedNumber(row.wd_norm, 4)}
                </TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">{fixedNumber(row.smd, 4)}</TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">{row.n_source}</TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">{row.n_target}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <h3 className="text-sm font-semibold">数据集两两比较</h3>
      <div className="overflow-hidden rounded-lg border border-border">
        <Table className="min-w-[520px]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">源域数据集</TableHead>
              <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">
                目标域数据集
              </TableHead>
              <TableHead className="h-9 bg-muted/40 px-3 text-right text-xs text-muted-foreground">
                平均距离
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {result.pairwise.map((row) => (
              <TableRow key={`${row.source_id}:${row.target_id}`}>
                <TableCell className="px-3 py-2">{row.source_name}</TableCell>
                <TableCell className="px-3 py-2">{row.target_name}</TableCell>
                <TableCell className="px-3 py-2 text-right tabular-nums">
                  {fixedNumber(row.mean_distance)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}

/**
 * 单特征分布 tab. This is the only physical tab that talks to the API again
 * (distributions are computed per feature on demand and are not stored).
 */
export function PhysicalDistribution({
  result,
  config,
}: {
  result: DomainShiftAnalysis
  config: DomainShiftConfig
}) {
  const [selectedFeature, setSelectedFeature] = useState("")
  const [distributionKind, setDistributionKind] = useState<"histogram" | "boxplot">("histogram")
  const [groupBy, setGroupBy] = useState<"dataset" | "domain">("dataset")
  const [bins, setBins] = useState(40)
  const [clip, setClip] = useState(true)
  const binsValid = Number.isInteger(bins) && bins >= 10 && bins <= 100
  const distributionBins = distributionKind === "histogram" ? bins : 40
  const feature = result.features.some((item) => item.name === selectedFeature)
    ? selectedFeature
    : (result.features[0]?.name ?? "")
  const distribution = useQuery({
    queryKey: ["domain-shift-distribution", config, feature, groupBy, distributionBins, clip],
    queryFn: () =>
      api.domainShiftDistribution({ ...config, feature, group_by: groupBy, bins: distributionBins, clip }),
    enabled: Boolean(feature) && (distributionKind === "boxplot" || binsValid),
  })

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field className="min-w-[220px] flex-1">
          <FieldLabel htmlFor="ds-feature">特征</FieldLabel>
          <NativeSelect
            id="ds-feature"
            aria-label="单特征"
            className="w-full"
            value={feature}
            onChange={(event) => setSelectedFeature(event.target.value)}
            disabled={!result.features.length}
          >
            {result.features.map((item) => (
              <NativeSelectOption key={item.name} value={item.name}>
                {item.name} · {item.group}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field className="w-full sm:w-36">
          <FieldLabel htmlFor="ds-distribution-kind">图形</FieldLabel>
          <NativeSelect
            id="ds-distribution-kind"
            aria-label="分布图形"
            className="w-full"
            value={distributionKind}
            onChange={(event) => setDistributionKind(event.target.value as "histogram" | "boxplot")}
          >
            <NativeSelectOption value="histogram">直方图</NativeSelectOption>
            <NativeSelectOption value="boxplot">箱线图</NativeSelectOption>
          </NativeSelect>
        </Field>
        <Field className="w-full sm:w-40">
          <FieldLabel htmlFor="ds-group-by">分布分组</FieldLabel>
          <NativeSelect
            id="ds-group-by"
            aria-label="分布分组"
            className="w-full"
            value={groupBy}
            onChange={(event) => setGroupBy(event.target.value as "dataset" | "domain")}
          >
            <NativeSelectOption value="dataset">按数据集</NativeSelectOption>
            <NativeSelectOption value="domain">按源域 / 目标域</NativeSelectOption>
          </NativeSelect>
        </Field>
        {distributionKind === "histogram" && (
          <Field className="w-full sm:w-36">
            <FieldLabel htmlFor="ds-bins">直方图分箱数</FieldLabel>
            <Input
              id="ds-bins"
              aria-label="直方图分箱数"
              aria-invalid={!binsValid}
              type="number"
              min={10}
              max={100}
              step={1}
              value={Number.isFinite(bins) ? bins : ""}
              onChange={(event) => setBins(event.target.valueAsNumber)}
            />
            {!binsValid && <FieldError>直方图分箱数须为 10 到 100 的整数。</FieldError>}
          </Field>
        )}
        <label htmlFor="ds-clip" className="flex h-8 items-center gap-2 text-sm">
          <Checkbox
            id="ds-clip"
            aria-label="裁剪极值"
            checked={clip}
            onChange={(event) => setClip(event.target.checked)}
          />
          裁剪极值
        </label>
      </div>
      <ErrorNotice error={distribution.error} />
      {!feature ? (
        <Empty title="暂无可查看分布的特征" />
      ) : distributionKind === "histogram" && !binsValid ? (
        <Empty title="请设置有效的直方图分箱数" />
      ) : distribution.isPending ? (
        <Loading />
      ) : distribution.data ? (
        <>
          <ChartBox
            chart={
              distributionKind === "boxplot"
                ? distributionBoxChart(distribution.data)
                : distributionChart(distribution.data)
            }
          />
          <div className="overflow-hidden rounded-lg border border-border">
            <Table className="min-w-[720px]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  {["数据集", "样本数", "均值", "标准差", "最小值", "中位数", "最大值"].map(
                    (label, index) => (
                      <TableHead
                        key={label}
                        className={cn(
                          "h-9 bg-muted/40 px-3 text-xs text-muted-foreground",
                          index > 0 && "text-right",
                        )}
                      >
                        {label}
                      </TableHead>
                    ),
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {distribution.data.statistics.map((row) => (
                  <TableRow key={row.source_id}>
                    <TableCell className="px-3 py-2">{row.name}</TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">{row.count}</TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {fixedNumber(row.mean)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {fixedNumber(row.std)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {fixedNumber(row.min)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {fixedNumber(row.median)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right tabular-nums">
                      {fixedNumber(row.max)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      ) : null}
    </div>
  )
}
