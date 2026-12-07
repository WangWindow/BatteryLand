import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { ChevronDown, CircleAlert, CircleCheck, TriangleAlert } from "lucide-react"
import { useState } from "react"
import { PageHeader, PageShell, Panel, Toolbar } from "@/components/layout"
import { SearchField, TotalCount } from "@/components/list-toolbar"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { type BundleDetail, type BundleFinding, type BundleSummary, bundlesApi } from "@/features/bundles/api"
import { Details, Empty, ErrorNotice, Loading, Pager, StateTag } from "../components/common"
import { QueryState } from "../components/query-state"
import {
  kindLabels,
  manifestRows,
  originLabels,
  permissionRows,
  verificationState,
  verificationSummary,
} from "../lib/bundles"
import { qk } from "../lib/query-keys"
import { useDebouncedValue } from "../lib/use-debounced-value"

const PAGE_SIZE = 50

function selectedKey(item: BundleSummary): string {
  return `${item.id}@${item.version}`
}

function FindingRow({ finding }: { finding: BundleFinding }) {
  const error = finding.severity === "error"
  const Icon = error ? CircleAlert : TriangleAlert
  return (
    <li className={error ? "flex gap-2 text-sm text-destructive" : "flex gap-2 text-sm text-warning"}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">
        <span className="mr-1 font-medium">{error ? "错误" : "警告"}</span>
        {finding.message}
      </span>
    </li>
  )
}

function DetailBody({ detail }: { detail: BundleDetail }) {
  const manifest = detail.manifest
  const findings = detail.verification.findings
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <StateTag state={verificationState(detail.verification)} />
        <span className="text-xs text-muted-foreground">{verificationSummary(detail.verification)}</span>
      </div>
      {manifest ? (
        <>
          <section className="flex flex-col gap-3">
            <h3 className="text-sm leading-[1.4] font-semibold">权限</h3>
            <Details values={permissionRows(manifest)} />
          </section>
          <section className="flex flex-col gap-3">
            <h3 className="text-sm leading-[1.4] font-semibold">兼容与生效</h3>
            <Details values={manifestRows(manifest)} />
          </section>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">清单不可用，无法汇总权限和兼容信息。</p>
      )}
      <section className="flex flex-col gap-3">
        <h3 className="text-sm leading-[1.4] font-semibold">校验结果</h3>
        {findings.length ? (
          <ul className="flex flex-col gap-2">
            {findings.map((finding) => (
              <FindingRow key={`${finding.severity}:${finding.message}`} finding={finding} />
            ))}
          </ul>
        ) : (
          <p className="flex items-center gap-2 text-sm text-success">
            <CircleCheck className="size-4" aria-hidden="true" />
            清单校验通过
          </p>
        )}
      </section>
      {manifest && (
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="sm" className="w-full justify-between px-0">
              清单 JSON
              <ChevronDown aria-hidden="true" />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <pre className="mt-2 max-h-[420px] overflow-auto rounded-md border border-border bg-muted/20 p-3 font-mono text-[11px] leading-relaxed">
              {JSON.stringify(manifest, null, 2)}
            </pre>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  )
}

export default function BundlesPage() {
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<string | null>(null)
  const debouncedSearch = useDebouncedValue(search)
  const query = useQuery({
    queryKey: qk.bundles(debouncedSearch, page),
    queryFn: ({ signal }) =>
      bundlesApi.list({ q: debouncedSearch || undefined, page, page_size: PAGE_SIZE }, signal),
    placeholderData: keepPreviousData,
  })
  const items = query.data?.items ?? []
  const current = items.find((item) => selectedKey(item) === selected) ?? items[0]
  const detail = useQuery({
    queryKey: qk.bundle(current?.id, current?.version),
    queryFn: ({ signal }) => {
      if (!current) throw new Error("没有选中的捆绑包")
      return bundlesApi.detail(current.id, current.version, signal)
    },
    enabled: Boolean(current),
    placeholderData: keepPreviousData,
  })

  return (
    <PageShell>
      <PageHeader title="捆绑包" description="查看登记表与数据目录中的捆绑包清单和校验结果。" />
      <Toolbar>
        <SearchField
          label="搜索捆绑包"
          placeholder="搜索名称、id 或版本…"
          value={search}
          onChange={(value) => {
            setSearch(value)
            setPage(1)
          }}
        />
        <TotalCount total={query.data?.total} />
      </Toolbar>
      <QueryState
        pending={query.isPending}
        error={query.error}
        empty={
          items.length ? undefined : (
            <Empty title={search ? "没有匹配的捆绑包" : "暂无捆绑包"}>
              <p className="text-sm text-muted-foreground">
                {search
                  ? "换个关键词再试。"
                  : "捆绑包为宿主增加可拆卸的能力，宿主从数据目录的 bundles/ 子目录和登记表读取它们。"}
              </p>
            </Empty>
          )
        }
      >
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="flex min-w-0 flex-col gap-3">
            <div className="overflow-hidden rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>名称</TableHead>
                    <TableHead>版本</TableHead>
                    <TableHead>类型</TableHead>
                    <TableHead>来源</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>校验</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => {
                    const active = current && selectedKey(current) === selectedKey(item)
                    return (
                      <TableRow key={selectedKey(item)} data-state={active ? "selected" : undefined}>
                        <TableCell className="max-w-[320px] whitespace-normal">
                          <button
                            type="button"
                            className="text-left font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                            aria-pressed={Boolean(active)}
                            onClick={() => setSelected(selectedKey(item))}
                          >
                            {item.name}
                            <span className="mt-0.5 block font-mono text-[11px] text-muted-foreground">
                              {item.id}
                            </span>
                          </button>
                        </TableCell>
                        <TableCell className="font-mono">{item.version}</TableCell>
                        <TableCell>{kindLabels[item.kind] ?? item.kind}</TableCell>
                        <TableCell>{originLabels[item.origin] ?? item.origin}</TableCell>
                        <TableCell>
                          <StateTag state={item.status} />
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <StateTag state={verificationState(item.verification)} />
                            <span className="text-xs text-muted-foreground">
                              {verificationSummary(item.verification)}
                            </span>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
            {query.data && query.data.total > PAGE_SIZE && (
              <Pager page={page} size={PAGE_SIZE} total={query.data.total} onChange={setPage} />
            )}
          </div>
          <Panel
            title="捆绑包详情"
            description={current ? `${current.name} · ${current.version}` : undefined}
          >
            {!current ? (
              <p className="text-sm text-muted-foreground">选择左侧捆绑包查看清单。</p>
            ) : detail.isPending ? (
              <Loading label="正在读取清单" />
            ) : detail.error ? (
              <ErrorNotice error={detail.error} />
            ) : detail.data ? (
              <DetailBody detail={detail.data} />
            ) : null}
          </Panel>
        </div>
      </QueryState>
    </PageShell>
  )
}
