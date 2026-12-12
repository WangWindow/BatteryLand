import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router-dom"
import { PageHeader, PageShell, Toolbar } from "@/components/layout"
import { SearchField, TotalCount } from "@/components/list-toolbar"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { api } from "../api/client"
import { Empty, Pager } from "../components/common"
import { QueryState } from "../components/query-state"
import { date } from "../lib/format"
import { categoryLabel, categoryOptions, entrySummary, targetDisplay, targetHref } from "../lib/operation-log"
import { qk } from "../lib/query-keys"
import { useDebouncedValue } from "../lib/use-debounced-value"

const PAGE_SIZE = 50

export default function OperationLogsPage() {
  const [search, setSearch] = useState("")
  const [category, setCategory] = useState("")
  const [page, setPage] = useState(1)
  // The query waits for typing to settle so it does not refetch per keystroke.
  const debouncedSearch = useDebouncedValue(search)
  const meta = useQuery({
    queryKey: qk.operationLogMeta(),
    queryFn: ({ signal }) => api.operationLogMeta(signal),
    staleTime: 5 * 60_000,
  })
  const query = useQuery({
    queryKey: qk.operationLogs(debouncedSearch, category, page),
    queryFn: ({ signal }) =>
      api.operationLogs(
        { q: debouncedSearch || undefined, category: category || undefined, page, page_size: PAGE_SIZE },
        signal,
      ),
    placeholderData: keepPreviousData,
  })
  const entries = query.data?.items ?? []

  return (
    <PageShell>
      <PageHeader title="操作日志" description="尚未接入登录，操作不关联执行人。" />
      <Toolbar>
        <SearchField
          label="搜索操作日志"
          placeholder="搜索操作或对象…"
          value={search}
          onChange={(value) => {
            setSearch(value)
            setPage(1)
          }}
        />
        <NativeSelect
          aria-label="操作类别"
          className="w-full sm:w-36"
          value={category}
          onChange={(event) => {
            setCategory(event.target.value)
            setPage(1)
          }}
        >
          {categoryOptions(meta.data).map((option) => (
            <NativeSelectOption key={option.value} value={option.value}>
              {option.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <TotalCount total={query.data?.total} />
      </Toolbar>
      <QueryState
        pending={query.isPending}
        error={query.error ?? meta.error}
        empty={
          !entries.length ? (
            <Empty title="暂无操作记录">
              <p className="text-sm text-muted-foreground">
                {search || category ? "换个关键词或类别再试。" : "执行创建、编辑、删除等操作后会在这里留痕。"}
              </p>
            </Empty>
          ) : undefined
        }
      >
        <div className="overflow-hidden rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>时间</TableHead>
                <TableHead>类别</TableHead>
                <TableHead>操作</TableHead>
                <TableHead>对象</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry) => {
                const href = targetHref(entry)
                return (
                  <TableRow key={entry.id}>
                    <TableCell className="whitespace-nowrap">{date(entry.created_at)}</TableCell>
                    <TableCell>
                      <span className="text-xs text-muted-foreground">
                        {categoryLabel(meta.data, entry.category)}
                      </span>
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{entry.action}</div>
                      {entrySummary(entry) && (
                        <div className="mt-0.5 max-w-[360px] text-xs text-muted-foreground">
                          {entrySummary(entry)}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="max-w-[280px] whitespace-normal">
                      {href ? (
                        <Link
                          to={href}
                          className="break-all text-primary hover:underline"
                          title={entry.target_id ?? undefined}
                        >
                          {targetDisplay(entry)}
                        </Link>
                      ) : (
                        <span className="break-all" title={entry.target_id ?? undefined}>
                          {targetDisplay(entry)}
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
        <Pager page={page} size={PAGE_SIZE} total={query.data?.total ?? 0} onChange={setPage} />
      </QueryState>
    </PageShell>
  )
}
