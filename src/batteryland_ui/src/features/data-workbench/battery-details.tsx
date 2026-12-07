import { useQuery } from "@tanstack/react-query"
import { api } from "@/api/client"
import type { DataSource } from "@/api/types"
import { Details, ErrorNotice, Loading, Modal, StatCard } from "@/components/common"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { date, metadataNames, number } from "@/lib/format"
import { qk } from "@/lib/query-keys"

/** Statistics and file metadata for one battery, opened from the workbench. */
export function BatteryDetails({
  id,
  sources,
  onClose,
}: {
  id: string
  sources: DataSource[]
  onClose: () => void
}) {
  const query = useQuery({ queryKey: qk.battery(id), queryFn: ({ signal }) => api.battery(id, signal) })
  const battery = query.data
  const numbers = Object.entries(battery?.metadata ?? {}).filter(
    (entry): entry is [string, number] => typeof entry[1] === "number",
  )
  const sequences = Object.entries(battery?.metadata ?? {}).filter(
    (entry): entry is [string, number[]] =>
      Array.isArray(entry[1]) && entry[1].length > 0 && entry[1].every((value) => typeof value === "number"),
  )
  return (
    <Modal title={battery?.file_name ?? "电池详情"} onClose={onClose} wide>
      <ErrorNotice error={query.error} />
      {query.isPending ? (
        <Loading />
      ) : (
        battery && (
          <>
            <Details
              values={{
                来源: sources.find((item) => item.id === battery.source_id)?.name,
                路径: battery.relative_key,
                状态: battery.availability === "available" ? "可用" : battery.availability,
                文件大小: battery.file_size_bytes
                  ? `${(battery.file_size_bytes / 1024 / 1024).toFixed(2)} MB`
                  : "—",
                最近修改: battery.modified_at_ns
                  ? date(new Date(battery.modified_at_ns / 1_000_000).toISOString())
                  : "—",
                登记时间: date(battery.created_at),
              }}
            />
            <h3 className="text-sm font-semibold">统计特征</h3>
            {numbers.length ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {numbers.map(([key, value]) => (
                  <StatCard key={key} label={metadataNames[key] ?? key} value={number(value)} />
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">此文件尚无登记的数值统计特征。</p>
            )}
            {sequences.length > 0 && (
              <div className="overflow-hidden rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead>统计序列</TableHead>
                      <TableHead>样本数</TableHead>
                      <TableHead>最小值</TableHead>
                      <TableHead>最大值</TableHead>
                      <TableHead>均值</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sequences.map(([key, values]) => (
                      <TableRow key={key}>
                        <TableCell>{metadataNames[key] ?? key}</TableCell>
                        <TableCell numeric>{values.length}</TableCell>
                        <TableCell numeric>{number(Math.min(...values))}</TableCell>
                        <TableCell numeric>{number(Math.max(...values))}</TableCell>
                        <TableCell numeric>
                          {number(values.reduce((sum, value) => sum + value / values.length, 0))}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </>
        )
      )}
    </Modal>
  )
}
