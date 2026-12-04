import { Download, Loader2 } from "lucide-react"
import { type ReactNode, useState } from "react"
import { download } from "@/api/client"
import type { Schema } from "@/api/types"
import { SectionHeader } from "@/components/battery-detail/panel"
import { ErrorNotice } from "@/components/common"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { cn } from "@/lib/utils"
import { formatCount } from "./model"

type IntegritySourceRow = Record<string, unknown>

function InlineLoading({ label }: { label: string }) {
  return (
    <p className="flex items-center gap-2 py-3 text-xs text-muted-foreground" role="status">
      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
      {label}
    </p>
  )
}

function AuditHeading({
  title,
  description,
  actions,
}: {
  title: string
  description: string
  actions?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

function numberAt(row: IntegritySourceRow, key: string): number | null {
  const value = row[key]
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function sourceName(row: IntegritySourceRow): string {
  return typeof row.source_name === "string"
    ? row.source_name
    : typeof row.source === "string"
      ? row.source
      : "未知来源"
}

export function DataAudits({
  quality,
  integrity,
  coverage,
  qualityLoading,
  integrityLoading,
  qualityError,
  integrityError,
}: {
  quality: Schema["QualityReport"] | undefined
  integrity: Schema["IntegrityReport"] | undefined
  coverage: Schema["Coverage"] | undefined
  qualityLoading: boolean
  integrityLoading: boolean
  qualityError: unknown
  integrityError: unknown
}) {
  const [downloading, setDownloading] = useState<"csv" | "json" | null>(null)
  const [downloadError, setDownloadError] = useState<unknown>(null)

  const total = coverage?.total ?? 0
  const analyzed = coverage?.analyzed ?? 0
  const pending = coverage ? Math.max(0, coverage.total - coverage.analyzed) : 0
  const complete = Boolean(coverage && total > 0 && analyzed === total)
  const manifestMessage = !coverage
    ? "正在核对分析覆盖…"
    : total === 0
      ? "还没有已分析的电池。"
      : complete
        ? `清单已就绪：${formatCount(quality?.unique_cells ?? analyzed)} 块去重电池。`
        : `仍有 ${formatCount(pending)} 块电池尚未完成分析，统一数据清单暂不可用。`

  async function runDownload(kind: "csv" | "json") {
    setDownloadError(null)
    setDownloading(kind)
    try {
      if (kind === "csv") {
        await download("/batteries/delivery-manifest.csv", "BatteryLife-统一数据清单.csv")
      } else {
        await download("/batteries/delivery-manifest.json", "BatteryLife-统一数据清单.json")
      }
    } catch (error) {
      setDownloadError(error)
    } finally {
      setDownloading(null)
    }
  }

  const flags = quality
    ? Object.entries(quality.flag_counts)
        .filter(([, count]) => count > 0)
        .sort((left, right) => right[1] - left[1])
    : []
  const window = integrity?.window_records ?? 100
  const summary = integrity?.summary ?? {}
  const integrityRows = (integrity?.per_source ?? []) as IntegritySourceRow[]
  const inspected = numberAt(summary, "inspected_records")

  return (
    <section className="mt-8" aria-labelledby="audits-title">
      <SectionHeader
        id="audits-title"
        title="数据核验"
        description="标签、协议与前 100 条记录核验；标记只描述数据现状。"
      />
      <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
        <span>
          核验覆盖{" "}
          <strong className="font-medium text-foreground tabular-nums">
            {formatCount(analyzed)} / {formatCount(total)}
          </strong>{" "}
          块电池
          {coverage && analyzed < total ? "，以下结果只覆盖已分析部分。" : "。"}
        </span>
      </div>

      <div className="mt-3 divide-y divide-border rounded-lg border border-border bg-card">
        <div className="px-4 py-4">
          <AuditHeading
            title="数据质量核验"
            description="寿命标签与测试协议的核对标记。"
            actions={
              quality ? (
                <p className="text-xs text-muted-foreground">
                  去重电池{" "}
                  <strong className="font-medium text-foreground tabular-nums">
                    {formatCount(quality.unique_cells)}
                  </strong>{" "}
                  · 需核对协议{" "}
                  <strong className="font-medium text-foreground tabular-nums">
                    {formatCount(quality.protocol_review_cells)}
                  </strong>
                </p>
              ) : undefined
            }
          />
          {qualityError && !quality ? (
            <ErrorNotice error={qualityError} />
          ) : qualityLoading && !quality ? (
            <InlineLoading label="正在读取数据质量核验…" />
          ) : !quality ? null : flags.length ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {flags.map(([flag, count]) => (
                <Badge
                  key={flag}
                  variant="outline"
                  className="h-auto rounded-md px-2 py-0.5 text-[11px] font-normal"
                  title={flag}
                >
                  {quality.flag_labels[flag] ?? flag}
                  <span className="font-medium tabular-nums">{formatCount(count)}</span>
                </Badge>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">没有质量标记。</p>
          )}
          {quality && (
            <div className="mt-3 overflow-hidden rounded-md border border-border">
              <Table>
                <TableHeader className="bg-muted/40">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="h-8 px-2 text-[11px]">来源</TableHead>
                    <TableHead className="h-8 px-2 text-right text-[11px]">电池</TableHead>
                    <TableHead className="h-8 px-2 text-right text-[11px]">有标记</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {quality.per_source.map((row) => (
                    <TableRow key={row.source_id}>
                      <TableCell className="px-2 py-1.5 text-xs">{row.source_name}</TableCell>
                      <TableCell className="px-2 py-1.5 text-right text-xs tabular-nums">
                        {formatCount(row.cells)}
                      </TableCell>
                      <TableCell className="px-2 py-1.5 text-right text-xs tabular-nums">
                        {formatCount(row.flagged)}
                      </TableCell>
                    </TableRow>
                  ))}
                  {!quality.per_source.length && (
                    <TableRow>
                      <TableCell colSpan={3} className="px-2 py-2 text-xs text-muted-foreground">
                        还没有可核验的电池。
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </div>

        <div className="px-4 py-4">
          <AuditHeading
            title="逐圈核验"
            description={`检查每块电池前 ${formatCount(window)} 条记录的编号与核心信号。`}
            actions={
              integrity ? (
                <p className="text-xs text-muted-foreground">
                  检查记录{" "}
                  <strong className="font-medium text-foreground tabular-nums">
                    {formatCount(inspected)}
                  </strong>{" "}
                  条
                </p>
              ) : undefined
            }
          />
          {integrityError && !integrity ? (
            <ErrorNotice error={integrityError} />
          ) : integrityLoading && !integrity ? (
            <InlineLoading label="正在读取逐圈核验…" />
          ) : !integrity ? null : (
            <>
              <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2 xl:grid-cols-4">
                {[
                  [`至少 ${formatCount(window)} 条`, "at_least_window"],
                  [`编号为 1–${formatCount(window)}`, "window_from_cycle_one"],
                  ["三信号等长", "window_with_core_equal_length"],
                  ["有跳号", "cells_with_gap_in_window"],
                ].map(([label, key]) => (
                  <div
                    key={key}
                    className="flex items-baseline justify-between gap-2 border-b border-border/60 py-1 sm:border-0"
                  >
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="font-medium tabular-nums">{formatCount(numberAt(summary, key))}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-2 overflow-hidden rounded-md border border-border">
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="h-8 px-2 text-[11px]">来源</TableHead>
                      <TableHead className="h-8 px-2 text-right text-[11px]">电池</TableHead>
                      <TableHead className="h-8 px-2 text-right text-[11px]">至少 {window} 条</TableHead>
                      <TableHead className="h-8 px-2 text-right text-[11px]">编号 1–{window}</TableHead>
                      <TableHead className="h-8 px-2 text-right text-[11px]">三信号有数值</TableHead>
                      <TableHead className="h-8 px-2 text-right text-[11px]">三信号等长</TableHead>
                      <TableHead className="h-8 px-2 text-right text-[11px]">有跳号</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {integrityRows.map((row) => (
                      <TableRow key={String(row.source_id ?? sourceName(row))}>
                        <TableCell className="px-2 py-1.5 text-xs">{sourceName(row)}</TableCell>
                        <TableCell className="px-2 py-1.5 text-right text-xs tabular-nums">
                          {formatCount(numberAt(row, "cells"))}
                        </TableCell>
                        <TableCell className="px-2 py-1.5 text-right text-xs tabular-nums">
                          {formatCount(numberAt(row, "at_least_window"))}
                        </TableCell>
                        <TableCell className="px-2 py-1.5 text-right text-xs tabular-nums">
                          {formatCount(numberAt(row, "window_from_cycle_one"))}
                        </TableCell>
                        <TableCell className="px-2 py-1.5 text-right text-xs tabular-nums">
                          {formatCount(numberAt(row, "window_with_core_finite"))}
                        </TableCell>
                        <TableCell className="px-2 py-1.5 text-right text-xs tabular-nums">
                          {formatCount(numberAt(row, "window_with_core_equal_length"))}
                        </TableCell>
                        <TableCell className="px-2 py-1.5 text-right text-xs tabular-nums">
                          {formatCount(numberAt(row, "cells_with_gap_in_window"))}
                        </TableCell>
                      </TableRow>
                    ))}
                    {!integrityRows.length && (
                      <TableRow>
                        <TableCell colSpan={7} className="px-2 py-2 text-xs text-muted-foreground">
                          还没有可核验的电池。
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </div>

        <div className="px-4 py-4">
          <AuditHeading
            title="统一数据清单"
            description="合并目录、质量核验与前 100 条记录核验，供线下复核；不含原始采样曲线。"
            actions={
              <>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!complete || downloading != null}
                  onClick={() => void runDownload("csv")}
                  title={complete ? "下载统一数据清单 CSV" : manifestMessage}
                >
                  {downloading === "csv" ? (
                    <Loader2 className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Download aria-hidden="true" />
                  )}
                  下载 CSV
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!complete || downloading != null}
                  onClick={() => void runDownload("json")}
                  title={complete ? "下载统一数据清单 JSON" : manifestMessage}
                >
                  {downloading === "json" ? (
                    <Loader2 className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Download aria-hidden="true" />
                  )}
                  下载 JSON
                </Button>
              </>
            }
          />
          <p
            className={cn("mt-2 text-sm", complete ? "text-muted-foreground" : "text-warning")}
            role="status"
          >
            {manifestMessage}
          </p>
          {downloadError ? <ErrorNotice error={downloadError} /> : null}
        </div>
      </div>
    </section>
  )
}
