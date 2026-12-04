import { Skeleton } from "@/components/ui/skeleton"
import { META_LABELS, metadataText, protocolStages, protocolStageText } from "./model"
import { SectionHeader } from "./panel"

export function BatteryConditions({
  metadata,
  pending = false,
}: {
  metadata: Record<string, unknown> | null | undefined
  pending?: boolean
}) {
  return (
    <section className="mt-8" aria-labelledby="battery-conditions-title">
      <SectionHeader
        id="battery-conditions-title"
        title="电池与测试条件"
        description="协议按原始阶段展示；缺失值显示“未提供”。"
      />
      <div className="mt-3 rounded-lg border border-border bg-card p-4">
        <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          {pending
            ? META_LABELS.map(([key]) => (
                <div key={key} className="min-w-0">
                  <Skeleton className="h-3 w-20 bg-foreground/10" />
                  <Skeleton className="mt-2 h-4 w-full max-w-64 bg-foreground/10" />
                </div>
              ))
            : META_LABELS.map(([key, label]) => {
                const value = metadata?.[key]
                const protocol = key === "charge_protocol" || key === "discharge_protocol"
                const stages = protocol ? protocolStages(value) : null
                return (
                  <div key={key} className={protocol ? "min-w-0 sm:col-span-2" : "min-w-0"}>
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="mt-1 text-[13px] break-words">
                      {!protocol ? (
                        metadataText(key, value)
                      ) : stages?.kind === "missing" ? (
                        "未提供"
                      ) : stages?.kind === "invalid" ? (
                        "记录结构待核对"
                      ) : (
                        <ol className="flex flex-col gap-1.5">
                          {stages?.stages.map((stage, index) => {
                            const stageKey = `${key}-${index}`
                            return (
                              <li key={stageKey} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                  阶段 {index + 1}
                                </span>
                                <span>{protocolStageText(stage)}</span>
                              </li>
                            )
                          })}
                        </ol>
                      )}
                    </dd>
                  </div>
                )
              })}
        </dl>
      </div>
    </section>
  )
}
