import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import { useState } from "react"
import { api } from "../../api/client"
import type {
  FederatedClient,
  FederatedClientStatus,
  FederatedRoom,
  JoinFederatedClient,
} from "../../api/client/experiments"
import type { Split } from "../../api/types"
import { ErrorNotice } from "../../components/common"
import { Button } from "../../components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog"
import { Input } from "../../components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table"
import { strategyLabel } from "../../lib/federated"
import { invalidateQueries, qk } from "../../lib/query-keys"
import { cn } from "../../lib/utils"
import { FederatedServerNotice } from "../federated-server/notice"
import { RoundResults } from "./round-results"

/**
 * The server room of a federated experiment and the clients that joined it.
 * Only a client knows the dataset behind its join; the room shows the logical
 * dataset reference the client chose.
 */

const activeRoomStates = new Set(["creating", "waiting", "training"])

const clientStatusLabels: Record<FederatedClientStatus, string> = {
  preparing: "准备中",
  joining: "加入中",
  training: "训练中",
  completed: "已完成",
  failed: "失败",
  interrupted: "已中断",
}

export function roomLine(room: FederatedRoom["room"]): string {
  if (!room) return "尚未创建房间，启动实验后创建。"
  switch (room.status) {
    case "creating":
      return "正在创建房间"
    case "waiting":
      return `等待客户端加入（已加入 ${room.joined} / 需要 ${room.expected_clients}）`
    case "training":
      if (room.completed_rounds === room.rounds) return "聚合已完成，正在汇总客户端评估和最终权重。"
      return `训练中（已完成 ${room.completed_rounds} / ${room.rounds} 轮）`
    case "completed":
      return "训练已完成"
    case "failed":
      return `训练失败（${room.error || "原因未知"}）`
    case "interrupted":
      return "训练已中断"
  }
}

function nextClientName(clients: FederatedClient[]): string {
  let next = clients.length + 1
  for (const client of clients) {
    const match = /^客户端(\d+)$/.exec(client.name)
    if (match) next = Math.max(next, Number(match[1]) + 1)
  }
  return `客户端${next}`
}

function datasetLabel(split: Split): string {
  return `${split.name} · 第 ${split.version} 版`
}

function JoinDialog({
  experimentId,
  clients,
  onClose,
  onJoined,
}: {
  experimentId: string
  clients: FederatedClient[]
  onClose: () => void
  onJoined: (message: string) => void
}) {
  const client = useQueryClient()
  const [name, setName] = useState(() => nextClientName(clients))
  const [splitId, setSplitId] = useState("")
  const datasets = useQuery({
    queryKey: qk.splitSelect(),
    queryFn: ({ signal }) => api.splits({ page: 1, page_size: 100 }, signal),
    staleTime: 30_000,
  })
  const join = useMutation({
    mutationFn: (body: JoinFederatedClient) => api.joinFederatedClient(experimentId, body),
    onSuccess: async (joined: FederatedClient) => {
      await invalidateQueries(client, qk.federatedRoom(experimentId))
      onJoined(`${joined.name} 已加入，正在准备数据集。`)
      onClose()
    },
  })

  const selected = datasets.data?.items.find((item) => item.id === splitId) ?? null
  const emptyName = name.trim().length === 0
  const submitReason = emptyName ? "请填写客户端名称。" : !selected ? "请选择一个数据集划分。" : null

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>加入联邦房间</DialogTitle>
          <DialogDescription>
            客户端只使用你在这里选择的数据集，服务端和其他客户端不会知道它。
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (!selected || emptyName) return
            join.mutate({ name: name.trim(), split_id: selected.id, split_version: selected.version })
          }}
        >
          <div className="flex flex-col gap-1.5 text-sm">
            <span id="federated-client-name" className="font-medium">
              客户端名称
            </span>
            <Input
              aria-labelledby="federated-client-name"
              value={name}
              autoFocus
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">数据集划分</legend>
            {datasets.isPending ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                正在读取数据集…
              </p>
            ) : datasets.isError ? (
              <ErrorNotice error={datasets.error} />
            ) : (datasets.data?.items.length ?? 0) === 0 ? (
              <p className="text-xs text-muted-foreground">还没有数据集划分；请先在「数据集划分」里创建。</p>
            ) : (
              <div className="flex max-h-64 flex-col gap-1 overflow-y-auto rounded-lg border border-border p-1">
                {datasets.data?.items.map((split) => (
                  <label
                    key={split.id}
                    className={cn(
                      "flex cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-muted",
                      splitId === split.id && "bg-muted",
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="federated-dataset"
                        className="size-3.5 accent-primary"
                        checked={splitId === split.id}
                        onChange={() => setSplitId(split.id)}
                      />
                      <span className="min-w-0 truncate font-medium">{datasetLabel(split)}</span>
                    </span>
                    <span className="pl-5.5 text-[11px] text-muted-foreground">
                      训练 {(split.counts.train ?? 0).toLocaleString("zh-CN")} · 验证{" "}
                      {(split.counts.val ?? 0).toLocaleString("zh-CN")} · 测试{" "}
                      {(split.counts.test ?? 0).toLocaleString("zh-CN")}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>

          <ErrorNotice error={join.error} />

          <DialogFooter>
            <div className="flex w-full flex-col items-end gap-2 sm:flex-row sm:justify-between">
              <span className="text-xs text-muted-foreground">{submitReason ?? ""}</span>
              <span className="flex gap-2">
                <Button type="button" variant="outline" onClick={onClose}>
                  取消
                </Button>
                <Button type="submit" disabled={Boolean(submitReason) || join.isPending}>
                  {join.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                  确认加入
                </Button>
              </span>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function FederatedRoomPanel({
  experimentId,
  refetchWhileRunning,
}: {
  experimentId: string
  /** The experiment itself is queued or running, so a room may appear soon. */
  refetchWhileRunning: boolean
}) {
  const [joinOpen, setJoinOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const room = useQuery({
    queryKey: qk.federatedRoom(experimentId),
    queryFn: ({ signal }) => api.federatedRoom(experimentId, signal),
    refetchInterval: (query) => {
      const status = query.state.data?.room?.status
      if (status) return activeRoomStates.has(status) ? 2000 : false
      return refetchWhileRunning ? 2000 : false
    },
  })
  const data: FederatedRoom | undefined = room.data
  const clients = data?.clients ?? []
  const allowed = data?.join_allowed === true
  const blockedReason = allowed
    ? null
    : (data?.join_blocked_reason ??
      (data?.room ? "当前不能加入客户端。" : "启动实验，房间创建后才能加入客户端。"))

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-sm font-medium">
          {room.isPending && !data
            ? "正在读取房间…"
            : room.isError && !data
              ? "房间状态暂不可读。"
              : roomLine(data?.room ?? null)}
        </p>
        <div className="flex flex-col items-end gap-1">
          <Button disabled={!allowed} onClick={() => setJoinOpen(true)}>
            加入客户端
          </Button>
          {blockedReason && <span className="text-xs text-muted-foreground">{blockedReason}</span>}
        </div>
      </div>
      {!room.isPending && !data?.room && !refetchWhileRunning && <FederatedServerNotice />}
      {notice && (
        <p className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">
          {notice}
        </p>
      )}
      <ErrorNotice error={room.error} />
      {data?.room && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {strategyLabel(data.room.strategy.name)} · 每轮本地训练 {data.room.local_epochs} 轮
            </span>
            <span>
              聚合进度 {data.room.completed_rounds} / {data.room.rounds}
            </span>
          </div>
          <progress
            aria-label="聚合进度"
            max={data.room.rounds}
            value={data.room.completed_rounds}
            className="block h-2 w-full overflow-hidden rounded-full accent-primary"
          />
        </div>
      )}
      <div className="overflow-hidden rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {["名称", "数据集", "状态"].map((head) => (
                <TableHead key={head}>{head}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {clients.length === 0 ? (
              <TableRow>
                <TableCell colSpan={3} className="text-sm text-muted-foreground">
                  还没有客户端加入。
                </TableCell>
              </TableRow>
            ) : (
              clients.map((item) => (
                <TableRow key={item.name}>
                  <TableCell className="font-medium">{item.name}</TableCell>
                  <TableCell>
                    <span>{item.dataset.name}</span>
                    <span className="text-muted-foreground"> · 第 {item.dataset.version} 版</span>
                  </TableCell>
                  <TableCell>
                    <span>{clientStatusLabels[item.status] ?? item.status}</span>
                    {item.detail && <p className="mt-0.5 text-xs text-muted-foreground">{item.detail}</p>}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      {data?.room && <RoundResults key={experimentId} data={data} />}
      {joinOpen && (
        <JoinDialog
          experimentId={experimentId}
          clients={clients}
          onClose={() => setJoinOpen(false)}
          onJoined={setNotice}
        />
      )}
    </div>
  )
}
