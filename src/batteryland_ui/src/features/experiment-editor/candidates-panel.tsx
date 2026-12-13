import { Search, Wrench } from "lucide-react"
import { useMemo, useState } from "react"
import { Input } from "../../components/ui/input"
import type { CandidateControls, CursorCandidates } from "./candidates"

const searchThreshold = 8
const emptyLine = "将光标放到字段或值上，查看这里可以填什么"

/**
 * The keeps-place discovery rail: candidates for the cursor position, the
 * component quick fix, and a search field only when the list is long enough to
 * need one.  The frame does not move between positions.
 */
export function CandidatesPanel({
  candidates,
  onAccept,
  onFix,
}: {
  candidates: CursorCandidates | null
  onAccept: CandidateControls["accept"]
  onFix: CandidateControls["applyFix"]
}) {
  const [query, setQuery] = useState("")
  const [lastContext, setLastContext] = useState("")
  const items = candidates?.items ?? []
  const contextKey = candidates
    ? `${candidates.path.join(".")}|${candidates.items.map((item) => item.key).join(",")}`
    : ""
  if (lastContext !== contextKey) {
    // A new position offers a new list; start that list with an empty search.
    setLastContext(contextKey)
    setQuery("")
  }
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return items
    return items.filter(
      (item) => item.label.toLowerCase().includes(needle) || item.detail.toLowerCase().includes(needle),
    )
  }, [items, query])
  const total = items.length
  const showSearch = total > searchThreshold
  const fix = candidates?.fix ?? null

  return (
    <aside
      aria-label="此处可填"
      className="flex h-[22rem] min-w-0 flex-col overflow-hidden border-t border-border bg-background lg:h-[min(66vh,640px)] lg:border-t-0 lg:border-l"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-2">
        <h3 className="text-xs font-semibold">此处可填</h3>
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {total === 0 ? "—" : query.trim() ? `显示 ${visible.length} / ${total}` : `${total} 项`}
        </span>
      </div>

      {showSearch && (
        <div className="border-b border-border p-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              aria-label="搜索此处可填项"
              placeholder="搜索可填项…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-8 pl-8 text-xs"
            />
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2">
        {fix && (
          <button
            type="button"
            className="mb-2 flex w-full items-center gap-2 rounded-md border border-dashed border-border px-2 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            onClick={() => onFix(fix.action)}
          >
            <Wrench className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span className="min-w-0 truncate">{fix.title}</span>
          </button>
        )}

        {visible.length > 0 ? (
          <div className="flex flex-col gap-0.5">
            {visible.map((candidate) => (
              <button
                key={candidate.key}
                type="button"
                className="flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                onClick={() => onAccept(candidate.item)}
              >
                <span className="flex w-full min-w-0 items-center gap-1.5">
                  <code className="min-w-0 truncate font-mono text-xs">{candidate.label}</code>
                  {candidate.required && (
                    <span className="inline-flex h-4 shrink-0 items-center rounded border border-warning/40 bg-warning/10 px-1 text-[10px] font-medium text-warning">
                      必填
                    </span>
                  )}
                </span>
                <span className="w-full truncate text-[11px] leading-4 text-muted-foreground">
                  {candidate.detail}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <p className="px-1 py-2 text-xs leading-relaxed text-muted-foreground">
            {total > 0 && query.trim() ? "没有匹配的可填项。" : emptyLine}
          </p>
        )}
      </div>
    </aside>
  )
}
