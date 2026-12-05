import { useQuery } from "@tanstack/react-query"
import { Check, Search } from "lucide-react"
import { useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import { api } from "../api/client"
import type { CheckpointBundle } from "../api/types"
import { ErrorNotice, Loading, Modal } from "./common"
import { Badge } from "./ui/badge"

const PAGE_SIZE = 200

async function allCheckpoints(signal?: AbortSignal): Promise<CheckpointBundle[]> {
  const first = await api.checkpoints({ page: 1, page_size: PAGE_SIZE }, signal)
  const items = [...first.items]
  const pages = Math.ceil(first.total / PAGE_SIZE)
  for (let page = 2; page <= pages; page += 1) {
    const next = await api.checkpoints({ page, page_size: PAGE_SIZE }, signal)
    items.push(...next.items)
  }
  return items
}

/** Searchable single-select over every checkpoint bundle. */
export function CheckpointPicker({
  selectedId,
  onSelect,
  onClose,
}: {
  selectedId: string
  onSelect: (bundle: CheckpointBundle) => void
  onClose: () => void
}) {
  const [search, setSearch] = useState("")
  const query = useQuery({
    queryKey: ["checkpoints", "picker"],
    queryFn: ({ signal }) => allCheckpoints(signal),
  })
  const rows = useMemo(() => {
    const term = search.trim().toLocaleLowerCase()
    const items = query.data ?? []
    if (!term) return items
    return items.filter((item) =>
      [item.name, item.model.type ?? "", item.component?.type ?? ""].some((value) =>
        value.toLocaleLowerCase().includes(term),
      ),
    )
  }, [query.data, search])
  return (
    <Modal
      title="选择源模型"
      wide
      onClose={onClose}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button variant="link" size="sm" className="px-0" asChild>
            <Link to="/weights">管理模型权重</Link>
          </Button>
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
        </div>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:max-w-sm">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label="搜索权重"
            autoFocus
            className="pl-8"
            placeholder="按权重名称或模型搜索…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <span className="text-xs text-muted-foreground">
          {query.isFetching ? "读取中…" : `${rows.length} 项`}
        </span>
      </div>
      <ErrorNotice error={query.error} />
      {query.isPending ? (
        <Loading label="正在读取模型权重" />
      ) : !rows.length ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-6 py-12 text-center">
          <p className="text-sm font-medium">{search ? "没有匹配的模型权重" : "还没有模型权重"}</p>
          <p className="text-xs text-muted-foreground">
            {search ? "换一个名称或模型试试。" : "先上传一份权重，再回来选择。"}
          </p>
          <Button variant="outline" size="sm" asChild>
            <Link to="/weights">前往模型权重</Link>
          </Button>
        </div>
      ) : (
        <div className="max-h-[min(56dvh,560px)] overflow-y-auto rounded-lg border border-border">
          <div className="divide-y divide-border">
            {rows.map((bundle) => {
              const selected = bundle.id === selectedId
              const model = bundle.model.type ?? bundle.component?.type ?? "—"
              return (
                <button
                  key={bundle.id}
                  type="button"
                  aria-pressed={selected}
                  className={cn(
                    "flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
                    selected && "bg-accent/60",
                  )}
                  onClick={() => onSelect(bundle)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{bundle.name}</span>
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      {model} · {bundle.origin === "run" ? "运行产出" : "上传"}
                    </span>
                  </span>
                  <Badge variant="outline" className="shrink-0 font-mono text-[11px]">
                    {bundle.files.length} 个文件
                  </Badge>
                  {selected && <Check className="size-4 shrink-0 text-primary" aria-hidden="true" />}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </Modal>
  )
}
