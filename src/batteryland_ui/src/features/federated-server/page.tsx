import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertCircle, Loader2, Play, Square } from "lucide-react"
import { api } from "../../api/client"
import type {
  FederatedServerRoom,
  FederatedServerRoomStatus,
  FederatedServerState,
  FederatedServerStatus,
} from "../../api/client/federated-server"
import { Empty, ErrorNotice, Loading } from "../../components/common"
import { PageHeader, PageShell, Panel, Section } from "../../components/layout"
import { Alert, AlertDescription } from "../../components/ui/alert"
import { Badge } from "../../components/ui/badge"
import { Button } from "../../components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table"
import { invalidateQueries, qk } from "../../lib/query-keys"
import { cn } from "../../lib/utils"

const serverStatusLabels: Record<FederatedServerState, string> = {
  stopped: "未启动",
  starting: "启动中",
  running: "运行中",
  failed: "启动失败",
}

const serverStatusTone: Record<FederatedServerState, string> = {
  stopped: "border-border bg-muted text-muted-foreground",
  starting: "border-warning/30 bg-warning/10 text-warning",
  running: "border-success/30 bg-success/10 text-success",
  failed: "border-destructive/30 bg-destructive/10 text-destructive",
}

const roomStatusLabels: Record<FederatedServerRoomStatus, string> = {
  waiting: "等待客户端加入",
  training: "训练中",
  completed: "已完成",
  failed: "失败",
}

const roomStatusTone: Record<FederatedServerRoomStatus, string> = {
  waiting: "border-warning/30 bg-warning/10 text-warning",
  training: "border-info/30 bg-info/10 text-info",
  completed: "border-success/30 bg-success/10 text-success",
  failed: "border-destructive/30 bg-destructive/10 text-destructive",
}

const failureReasonLabels: Record<string, string> = {
  join_timeout: "等待客户端加入超时",
  too_few_updates: "有效更新数量不足",
  aborted: "已中止",
  error: "服务端错误",
}

function StatusTag({ label, tone }: { label: string; tone: string }) {
  return (
    <Badge variant="outline" className={cn("h-5 rounded-full px-2 text-[11px] font-medium", tone)}>
      {label}
    </Badge>
  )
}

function failureText(room: FederatedServerRoom): string {
  if (!room.failure) return "—"
  return room.failure.detail || failureReasonLabels[room.failure.reason] || room.failure.reason
}

export default function FederatedServerPage() {
  const client = useQueryClient()
  const status = useQuery({
    queryKey: qk.federatedServer(),
    queryFn: ({ signal }) => api.federatedServerStatus(signal),
    staleTime: 0,
    refetchInterval: (query) => {
      const state = query.state.data?.status
      return state === "starting" || state === "running" ? 2000 : false
    },
  })
  function applyStatus(next: FederatedServerStatus) {
    client.setQueryData(qk.federatedServer(), next)
    void invalidateQueries(client, qk.federatedServer())
  }
  const start = useMutation({
    mutationFn: () => api.startFederatedServer(),
    onSuccess: applyStatus,
  })
  const stop = useMutation({
    mutationFn: () => api.stopFederatedServer(),
    onSuccess: applyStatus,
  })

  const data = status.data
  const state = data?.status
  const busy = start.isPending || stop.isPending
  const action =
    state === "running" ? (
      <Button variant="outline" disabled={busy} onClick={() => stop.mutate()}>
        {stop.isPending ? (
          <Loader2 className="animate-spin" aria-hidden="true" />
        ) : (
          <Square aria-hidden="true" />
        )}
        停止服务端
      </Button>
    ) : state === "stopped" || state === "failed" ? (
      <Button disabled={busy} onClick={() => start.mutate()}>
        {start.isPending ? (
          <Loader2 className="animate-spin" aria-hidden="true" />
        ) : (
          <Play aria-hidden="true" />
        )}
        启动服务端
      </Button>
    ) : null
  const rooms = data?.rooms ?? []
  const strategies = data?.strategies ?? []

  return (
    <PageShell>
      <PageHeader
        title="服务端"
        description="建房间、下发全局模型、聚合各客户端的更新；由平台在本机启动和管理。"
      />
      <ErrorNotice error={status.error ?? start.error ?? stop.error} onRetry={() => void status.refetch()} />
      {status.isPending ? (
        <Loading />
      ) : (
        data && (
          <>
            <Panel title="服务端状态" actions={action} bodyClassName="flex flex-col gap-3">
              <dl className="flex flex-wrap items-center gap-x-8 gap-y-2 text-sm">
                <div className="flex items-center gap-2">
                  <dt className="text-muted-foreground">状态</dt>
                  <dd>
                    <StatusTag label={serverStatusLabels[data.status]} tone={serverStatusTone[data.status]} />
                  </dd>
                </div>
                {data.status === "running" && data.url && (
                  <div className="flex min-w-0 items-center gap-2">
                    <dt className="shrink-0 text-muted-foreground">地址</dt>
                    <dd className="min-w-0">
                      <code className="font-mono text-[12px] break-all">{data.url}</code>
                    </dd>
                  </div>
                )}
              </dl>
              {data.status === "starting" && (
                <p className="text-sm text-muted-foreground">服务端正在启动，就绪后会显示地址。</p>
              )}
              {data.status === "failed" && (
                <Alert variant="destructive">
                  <AlertCircle aria-hidden="true" />
                  <AlertDescription>{data.error || "服务端启动失败。"}</AlertDescription>
                </Alert>
              )}
            </Panel>

            <Section title="房间" description="服务端上的联邦房间与训练进度。">
              {rooms.length === 0 ? (
                <Empty title="还没有房间">
                  <p className="text-sm text-muted-foreground">启动联邦实验后，平台会在这里显示房间进度。</p>
                </Empty>
              ) : (
                <div className="overflow-hidden rounded-lg border border-border">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        {["名称", "状态", "轮次", "客户端", "失败原因"].map((head) => (
                          <TableHead key={head}>{head}</TableHead>
                        ))}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rooms.map((room) => (
                        <TableRow key={room.room_id}>
                          <TableCell className="font-medium">{room.name}</TableCell>
                          <TableCell>
                            <StatusTag
                              label={roomStatusLabels[room.status]}
                              tone={roomStatusTone[room.status]}
                            />
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            第 {room.round} / {room.rounds} 轮
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            已加入 {room.joined} / 需要 {room.expected_clients}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{failureText(room)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </Section>

            <Section title="聚合策略" description="策略在每个实验的房间设置里选择，建房时交给服务端执行。">
              {strategies.length === 0 ? (
                <p className="text-sm text-muted-foreground">服务端没有可运行的聚合策略。</p>
              ) : (
                <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
                  {strategies.map((strategy) => (
                    <div key={strategy.name} className="flex flex-col gap-0.5 px-3 py-2">
                      <code className="font-mono text-sm">{strategy.name}</code>
                      <span className="text-xs leading-relaxed text-muted-foreground">
                        {strategy.description}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Section>
          </>
        )
      )}
    </PageShell>
  )
}
