import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { FederatedSplitPreview } from "../../api/types"
import { number } from "../../lib/format"
import { labelRangeText } from "./model"

type PreviewStats = Pick<FederatedSplitPreview, "clients" | "val_count" | "test_count">

/** One compact table answering "is this partition usable": sizes and life-label spread per client. */
export function PreviewTable({ preview, footer = true }: { preview: PreviewStats; footer?: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="overflow-hidden rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-9 bg-muted/40 px-3 text-xs text-muted-foreground">客户端</TableHead>
              <TableHead className="h-9 bg-muted/40 px-3 text-right text-xs text-muted-foreground">
                成员数
              </TableHead>
              <TableHead className="h-9 bg-muted/40 px-3 text-right text-xs text-muted-foreground">
                有标签
              </TableHead>
              <TableHead
                className="h-9 bg-muted/40 px-3 text-right text-xs text-muted-foreground"
                title="寿命标签：最小 / 中位 / 最大"
              >
                最小 / 中位 / 最大
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {preview.clients.map((client) => (
              <TableRow key={client.name}>
                <TableCell className="px-3 py-2.5 font-medium">{client.name}</TableCell>
                <TableCell className="px-3 py-2.5 text-right tabular-nums">
                  {number(client.member_count)}
                </TableCell>
                <TableCell className="px-3 py-2.5 text-right tabular-nums">
                  {number(client.labelled_count)}
                </TableCell>
                <TableCell className="px-3 py-2.5 text-right font-mono text-xs tabular-nums">
                  {labelRangeText(client.labels)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {footer && (
        <p className="text-xs text-muted-foreground tabular-nums">
          共用验证 {number(preview.val_count)} · 共用测试 {number(preview.test_count)}
        </p>
      )}
    </div>
  )
}
