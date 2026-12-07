import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { Search } from "lucide-react"
import { useState } from "react"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { api } from "../api/client"
import { Empty, ErrorNotice, Loading, PageHeader, Pager } from "../components/common"
import { date } from "../lib/format"
import { categoryLabel, categoryOptions, entrySummary, targetDisplay } from "../lib/operation-log"
import { useDebouncedValue } from "../lib/use-debounced-value"

const PAGE_SIZE = 50

export default function OperationLogsPage() {
  const [search, setSearch] = useState("")
  const [category, setCategory] = useState("")
  const [page, setPage] = useState(1)
  // The query waits for typing to settle so it does not refetch per keystroke.
  const debouncedSearch = useDebouncedValue(search)
  const meta = useQuery({
    queryKey: ["operation-log-meta"],
    queryFn: ({ signal }) => api.operationLogMeta(signal),
    staleTime: 5 * 60_000,
  })
  const query = useQuery({
    queryKey: ["operation-logs", debouncedSearch, category, page],
    queryFn: ({ signal }) =>
      api.operationLogs(
        { q: debouncedSearch || undefined, category: category || undefined, page, page_size: PAGE_SIZE },
        signal,
      ),
    placeholderData: keepPreviousData,
  })
  const entries = query.data?.items ?? []

  return (
    <div className="ui-root">
      <PageHeader
        title="操作日志"
        description="记录会改动系统状态的操作。当前还没有登录功能，操作不会关联到具体执行人。"
      />
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:max-w-xs">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label="搜索操作日志"
            placeholder="搜索操作或对象…"
            className="pl-8"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setPage(1)
            }}
          />
        </div>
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
        <span className="ml-auto text-xs text-muted-foreground">
          {query.data?.total.toLocaleString() ?? "—"} 项
        </span>
      </div>
      <ErrorNotice error={query.error ?? meta.error} />
      {query.isPending ? (
        <Loading />
      ) : !entries.length ? (
        <Empty title="暂无操作记录">
          <p className="text-sm text-muted-foreground">
            {search || category ? "换个关键词或类别再试。" : "执行创建、编辑、删除等操作后会在这里留痕。"}
          </p>
        </Empty>
      ) : (
        <>
          <div className="my-3 overflow-hidden rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">时间</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">类别</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">操作</TableHead>
                  <TableHead className="h-9 bg-muted/40 px-4 text-xs text-muted-foreground">对象</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell className="px-4 py-3 whitespace-nowrap">{date(entry.created_at)}</TableCell>
                    <TableCell className="px-4 py-3">
                      <span className="text-xs text-muted-foreground">
                        {categoryLabel(meta.data, entry.category)}
                      </span>
                    </TableCell>
                    <TableCell className="px-4 py-3">
                      <div className="font-medium">{entry.action}</div>
                      {entrySummary(entry) && (
                        <div className="mt-0.5 max-w-[360px] text-xs text-muted-foreground">
                          {entrySummary(entry)}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="max-w-[280px] px-4 py-3 whitespace-normal">
                      <span className="break-all" title={entry.target_id ?? undefined}>
                        {targetDisplay(entry)}
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pager page={page} size={PAGE_SIZE} total={query.data?.total ?? 0} onChange={setPage} />
        </>
      )}
    </div>
  )
}
