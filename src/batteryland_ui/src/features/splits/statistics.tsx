import type { Schema } from "@/api/types"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { partitions, partLabel } from "@/lib/format"
import type { PartitionScope } from "./model"

export function Statistics({
  statistics,
  scope,
  onScopeChange,
}: {
  statistics: Schema["DatasetStatistics"] | null | undefined
  scope: PartitionScope
  onScopeChange: (scope: PartitionScope) => void
}) {
  if (!statistics) return <p className="text-sm text-muted-foreground">尚无预计算统计特征。</p>
  const scopes = ["all", ...partitions] as const
  const values = statistics.scopes[scope]
  return (
    <section aria-label="数据统计" className="flex flex-col gap-3">
      <Tabs value={scope} onValueChange={(value) => onScopeChange(value as PartitionScope)}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList variant="line" aria-label="统计范围">
            {scopes.map((key) => (
              <TabsTrigger key={key} value={key} className="px-2.5">
                {key === "all" ? "全部" : partLabel[key]}
                <span className="font-mono text-[11px] tabular-nums opacity-60">
                  {statistics.scopes[key].sample_count.toLocaleString()}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
          <span className="text-xs text-muted-foreground">{values.sample_count.toLocaleString()} 个样本</span>
        </div>
        {scopes.map((key) => (
          <TabsContent key={key} value={key} className="mt-2">
            <ScopeStatistics values={statistics.scopes[key]} />
          </TabsContent>
        ))}
      </Tabs>
    </section>
  )
}

function ScopeStatistics({ values }: { values: Schema["StatisticsScope"] }) {
  if (!Object.keys(values.attributes).length)
    return <p className="text-sm text-muted-foreground">没有已登记的属性。</p>
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>属性</TableHead>
            <TableHead>分布或范围</TableHead>
            <TableHead numeric>有效</TableHead>
            <TableHead numeric>缺失</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {Object.entries(values.attributes).map(([name, value]) => (
            <TableRow key={name}>
              <TableCell>{name}</TableCell>
              <TableCell className="text-muted-foreground">
                {value.kind === "numeric"
                  ? `均值 ${value.mean ?? "—"} · ${value.min ?? "—"} – ${value.max ?? "—"}`
                  : (value.categories?.map((item) => `${String(item.value)} (${item.count})`).join(" · ") ??
                    "—")}
              </TableCell>
              <TableCell numeric>{value.valid_count}</TableCell>
              <TableCell numeric>{value.missing_count}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
