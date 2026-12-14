import { useState } from "react"
import type { FederatedRoom } from "@/api/types"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

function value(raw?: number | null) {
  return raw == null ? "—" : raw.toLocaleString("zh-CN", { maximumSignificantDigits: 5 })
}

function scores(metrics?: Record<string, number>) {
  if (!metrics || !Object.keys(metrics).length) return "—"
  return Object.entries(metrics).map(([name, score]) => (
    <div key={name}>
      {name} {value(score)}
    </div>
  ))
}

/** Round evaluations use the incoming model; final evaluations use the last aggregate. */
export function RoundResults({ data }: { data: FederatedRoom }) {
  const [selection, select] = useState("")
  const latest = data.rounds.at(-1)
  const final = data.room?.status === "completed" && data.clients.some((client) => client.final)
  if (!latest && !final) return null
  const aggregate = data.rounds.find((row) => String(row.round) === selection) ?? (final ? undefined : latest)
  const key = aggregate ? String(aggregate.round) : "final"
  const rows = data.clients.map((client) => {
    const local = client.rounds.find((row) => row.round === aggregate?.round)
    return { name: client.name, local, evaluation: key === "final" ? client.final : local }
  })
  const total =
    rows.length === data.room?.expected_clients && rows.every((row) => row.local?.samples != null)
      ? rows.reduce((sum, row) => sum + (row.local?.samples ?? 0), 0)
      : 0
  const fedavg = data.room?.strategy.name === "fedavg"
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">聚合与本地评估</h3>
        <NativeSelect aria-label="查看联邦轮次" value={key} onChange={(event) => select(event.target.value)}>
          {data.rounds.map((row) => (
            <NativeSelectOption key={row.round} value={row.round}>
              第 {row.round} 轮
            </NativeSelectOption>
          ))}
          {final && <NativeSelectOption value="final">最终全局模型</NativeSelectOption>}
        </NativeSelect>
      </div>
      <div className="overflow-hidden rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>客户端</TableHead>
              {aggregate && (
                <>
                  <TableHead numeric>{fedavg ? "样本 / 权重" : "样本"}</TableHead>
                  <TableHead numeric>损失</TableHead>
                </>
              )}
              <TableHead numeric>验证集</TableHead>
              <TableHead numeric>测试集</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ name, local, evaluation }) => (
              <TableRow key={name}>
                <TableCell>{name}</TableCell>
                {aggregate && (
                  <>
                    <TableCell numeric>
                      {local?.samples?.toLocaleString("zh-CN") ?? "—"}
                      {fedavg && total > 0 && local?.samples != null
                        ? ` / ${((100 * local.samples) / total).toFixed(1)}%`
                        : ""}
                    </TableCell>
                    <TableCell numeric>{value(local?.loss)}</TableCell>
                  </>
                )}
                <TableCell numeric>{scores(evaluation?.validation)}</TableCell>
                <TableCell numeric>{scores(evaluation?.test)}</TableCell>
              </TableRow>
            ))}
            {aggregate && (
              <TableRow className="bg-muted/40">
                <TableCell>客户端均值</TableCell>
                <TableCell numeric>—</TableCell>
                <TableCell numeric>{value(aggregate.train.loss)}</TableCell>
                <TableCell numeric>{scores(aggregate.validation)}</TableCell>
                <TableCell numeric>{scores(aggregate.test)}</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">
        {aggregate
          ? "验证和测试使用本轮下发的全局模型；损失来自本地训练。指标按客户端取平均，样本数以客户端回执为准。"
          : "最后一轮聚合后，各客户端分别在自己的验证集和测试集上评估同一个全局模型。"}
      </p>
    </div>
  )
}
