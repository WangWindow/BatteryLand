import { ArrowRight } from "lucide-react"
import { Link } from "react-router-dom"
import { formatCount, formatValue } from "@/components/battery-detail/model"
import { SectionHeader } from "@/components/battery-detail/panel"
import { Badge } from "@/components/ui/badge"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { type Classification, capacityText, displayName } from "./model"

export function RecordRanges({ selected }: { selected: Classification[] }) {
  return (
    <section className="rounded-lg border border-border bg-card" aria-labelledby="trend-ranges-title">
      <div className="border-b border-border px-4 py-3">
        <SectionHeader
          id="trend-ranges-title"
          title="所选电池的记录范围"
          description="寿命标签按原文件显示，不用于对齐曲线。"
        />
      </div>
      <div className="p-4">
        {selected.length ? (
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 text-xs">
                <TableHead>数据来源</TableHead>
                <TableHead>电池编号</TableHead>
                <TableHead>正极体系</TableHead>
                <TableHead>电池形态</TableHead>
                <TableHead className="text-right">标称容量</TableHead>
                <TableHead className="text-right">有效容量点</TableHead>
                <TableHead className="text-right">首个有效容量 (Ah)</TableHead>
                <TableHead className="text-right">最大 Cycle</TableHead>
                <TableHead>原有寿命标签</TableHead>
                <TableHead aria-label="操作" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {selected.map((row) => (
                <TableRow key={row.battery_id}>
                  <TableCell className="text-muted-foreground">{row.source_name}</TableCell>
                  <TableCell className="font-mono text-[12px]" title={row.file_name}>
                    {displayName(row.file_name)}
                  </TableCell>
                  <TableCell>{row.categories.cathode}</TableCell>
                  <TableCell>{row.categories.form_factor}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {capacityText(row.nominal_capacity_ah)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatCount(row.valid_discharge_points)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.first_discharge_ah == null ? "未提供" : formatValue(row.first_discharge_ah, 4)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatCount(row.cycle_max)}</TableCell>
                  <TableCell>
                    <span className="inline-flex items-center gap-1.5">
                      {row.label == null ? (
                        <span className="text-muted-foreground">无标签</span>
                      ) : (
                        <span className="tabular-nums">{formatCount(row.label)}</span>
                      )}
                      {row.label_beyond_detail && (
                        <Badge variant="outline" className="h-4 px-1.5 text-[10px] text-warning">
                          超出详细曲线
                        </Badge>
                      )}
                    </span>
                  </TableCell>
                  <TableCell className="text-right">
                    <Link
                      to={`/battery-detail?battery=${encodeURIComponent(row.battery_id)}`}
                      className="inline-flex items-center gap-1 text-primary hover:underline"
                      aria-label={`查看 ${row.source_name} / ${displayName(row.file_name)} 电池详情`}
                    >
                      查看
                      <ArrowRight className="size-3.5" aria-hidden="true" />
                    </Link>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="py-8 text-center text-sm text-muted-foreground">添加电池后显示记录范围。</p>
        )}
      </div>
    </section>
  )
}
