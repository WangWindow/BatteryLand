import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2, MoreHorizontal, Plus, Square, Trash2 } from "lucide-react"
import { type ReactNode, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { PageHeader, PageShell, Toolbar } from "@/components/layout"
import { SearchField, TotalCount } from "@/components/list-toolbar"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { api } from "../../api/client"
import { Empty, Pager, StateTag } from "../../components/common"
import { QueryState } from "../../components/query-state"
import { date } from "../../lib/format"
import { experimentScopedKeys, invalidateQueries, qk, removeQueries } from "../../lib/query-keys"

const states = [
  ["", "全部状态"],
  ["draft", "待提交"],
  ["queued", "排队中"],
  ["starting", "启动中"],
  ["running", "运行中"],
  ["succeeded", "已完成"],
  ["failed", "失败"],
  ["cancelled", "已取消"],
  ["stopped", "已停止"],
  ["needs_reconciliation", "需检查"],
]
const liveStates = new Set(["queued", "starting", "running", "stopping"])
const deletableStates = new Set(["draft", "succeeded", "failed", "cancelled", "stopped"])
const stoppableStates = new Set(["queued", "starting", "running"])
const deleteBlockedReason = (state: string) =>
  state === "needs_reconciliation" ? "请先核实原训练进程的状态。" : "请先终止实验并等待任务结束后再删除。"

export type ExperimentsListProps = {
  /** Show only federated experiments when true, only ordinary ones when false. */
  federated: boolean
  title: string
  /** Used in the empty-state titles: 还没有{noun} / 没有匹配的{noun}. */
  noun: string
  createLabel: string
  createHref: string
  extraAction?: ReactNode
  emptyDescription: string
  /** Optional line between the page header and the list controls. */
  notice?: ReactNode
}

export default function ExperimentsList({
  federated,
  title,
  noun,
  createLabel,
  createHref,
  extraAction,
  emptyDescription,
  notice,
}: ExperimentsListProps) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const [search, setSearch] = useState("")
  const [state, setState] = useState("")
  const [page, setPage] = useState(1)
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null)
  const query = useQuery({
    queryKey: qk.experiments(federated, search, state, page),
    queryFn: ({ signal }) =>
      api.experiments(
        { q: search || undefined, state: state || undefined, federated, page, page_size: 30 },
        signal,
      ),
    placeholderData: keepPreviousData,
    // Keep the list fresh only while something can still change; drafts and
    // finished runs do not need a request every few seconds.
    refetchInterval: (candidate) =>
      candidate.state.data?.items.some((item) => liveStates.has(item.state)) ? 10_000 : false,
  })
  const stop = useMutation({
    mutationFn: (id: string) => api.stop(id),
    onSuccess: () => {
      void invalidateQueries(client, qk.experimentsPrefix())
    },
  })
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteExperiment(id),
    onSuccess: (_, id) => {
      removeQueries(client, ...experimentScopedKeys(id))
      if (query.data?.items.length === 1 && page > 1) setPage((current) => current - 1)
      void invalidateQueries(client, qk.experimentsPrefix())
      setDeleteTarget(null)
    },
  })
  return (
    <PageShell>
      <PageHeader
        title={title}
        actions={
          <>
            {extraAction}
            <Button asChild>
              <Link to={createHref}>
                <Plus aria-hidden="true" />
                {createLabel}
              </Link>
            </Button>
          </>
        }
      />
      {notice}
      <Toolbar>
        <SearchField
          label={`搜索${noun}`}
          placeholder={`搜索${noun}名称或 ID…`}
          value={search}
          onChange={(value) => {
            setSearch(value)
            setPage(1)
          }}
        />
        <NativeSelect
          aria-label={`${noun}状态`}
          className="w-full sm:w-36"
          value={state}
          onChange={(event) => {
            setState(event.target.value)
            setPage(1)
          }}
        >
          {states.map(([value, label]) => (
            <NativeSelectOption key={value} value={value}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <TotalCount total={query.data?.total} />
      </Toolbar>
      <QueryState
        pending={query.isPending}
        error={query.error ?? stop.error}
        empty={
          !query.data?.items.length ? (
            search || state ? (
              <Empty title={`没有匹配的${noun}`}>
                <Button
                  variant="outline"
                  onClick={() => {
                    setSearch("")
                    setState("")
                    setPage(1)
                  }}
                >
                  清除搜索和筛选
                </Button>
              </Empty>
            ) : (
              <Empty title={`还没有${noun}`}>
                <p className="text-sm text-muted-foreground">{emptyDescription}</p>
                <Button asChild>
                  <Link to={createHref}>{createLabel}</Link>
                </Button>
              </Empty>
            )
          ) : undefined
        }
      >
        <div className="overflow-hidden rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{noun}</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>请求设备</TableHead>
                <TableHead>实际设备</TableHead>
                <TableHead>创建时间</TableHead>
                <TableHead className="w-10">
                  <span className="sr-only">操作</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data?.items.map((experiment) => {
                const deletable = deletableStates.has(experiment.state)
                const stoppable = stoppableStates.has(experiment.state)
                const stopping = stop.isPending && stop.variables === experiment.id
                return (
                  <TableRow key={experiment.id}>
                    <TableCell>
                      <Link
                        to={`/experiments/${experiment.id}`}
                        className="flex flex-col gap-0.5 text-foreground hover:text-primary"
                      >
                        <span className="font-medium">{experiment.name}</span>
                        <span className="font-mono text-[11px] break-all text-muted-foreground">
                          {experiment.id}
                        </span>
                      </Link>
                    </TableCell>
                    <TableCell>
                      <StateTag state={experiment.state} />
                    </TableCell>
                    <TableCell>{experiment.requested_device ?? "—"}</TableCell>
                    <TableCell>
                      {experiment.actual_device ?? experiment.effective_device ?? "等待调度"}
                    </TableCell>
                    <TableCell>{date(experiment.created_at)}</TableCell>
                    <TableCell className="text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`${noun}操作：${experiment.name}`}
                          >
                            <MoreHorizontal aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-44">
                          <DropdownMenuItem onSelect={() => navigate(`/experiments/${experiment.id}`)}>
                            查看{noun}
                          </DropdownMenuItem>
                          {experiment.state === "draft" && (
                            <DropdownMenuItem
                              onSelect={() => navigate(`/experiments/new?edit=${experiment.id}`)}
                            >
                              编辑配置
                            </DropdownMenuItem>
                          )}
                          {stoppable && (
                            <DropdownMenuItem disabled={stopping} onSelect={() => stop.mutate(experiment.id)}>
                              {stopping ? (
                                <Loader2 className="animate-spin" aria-hidden="true" />
                              ) : (
                                <Square aria-hidden="true" />
                              )}
                              终止{noun}
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            disabled={!deletable}
                            title={deletable ? undefined : deleteBlockedReason(experiment.state)}
                            onSelect={() => {
                              remove.reset()
                              setDeleteTarget({ id: experiment.id, name: experiment.name })
                            }}
                          >
                            <Trash2 aria-hidden="true" />
                            删除{noun}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
        <Pager page={page} size={30} total={query.data?.total ?? 0} onChange={setPage} />
      </QueryState>
      {deleteTarget && (
        <ConfirmDialog
          title={`删除${noun}`}
          description={
            <p>确定删除“{deleteTarget.name}”吗？实验记录和结果索引会移除，磁盘产物会保留。此操作无法撤销。</p>
          }
          confirmLabel={`删除${noun}`}
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutate(deleteTarget.id)}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </PageShell>
  )
}
