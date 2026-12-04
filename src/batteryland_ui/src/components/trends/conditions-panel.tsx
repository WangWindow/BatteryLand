import { metadataText, protocolStages, protocolStageText } from "@/components/battery-detail/model"
import { SectionHeader } from "@/components/battery-detail/panel"
import type { Classification, TrajectoryItem } from "./model"
import { displayName } from "./model"

function ProtocolValue({
  value,
  fallback,
}: {
  value: unknown
  fallback: { stages: string; control: string }
}) {
  const stages = protocolStages(value)
  if (stages.kind === "stages") {
    return (
      <ol className="flex flex-col gap-1">
        {stages.stages.map((stage, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: protocol stages are positional records without an identity
          <li key={`${index}-${protocolStageText(stage)}`} className="flex flex-wrap items-baseline gap-1.5">
            <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
              阶段 {index + 1}
            </span>
            <span>{protocolStageText(stage)}</span>
          </li>
        ))}
      </ol>
    )
  }
  return (
    <span>
      {fallback.stages}
      <span className="text-muted-foreground"> · {fallback.control}</span>
    </span>
  )
}

export function ConditionsPanel({
  selected,
  drawn,
}: {
  selected: Classification[]
  drawn: Record<string, TrajectoryItem>
}) {
  return (
    <section className="rounded-lg border border-border bg-card" aria-labelledby="trend-conditions-title">
      <div className="border-b border-border px-4 py-3">
        <SectionHeader
          id="trend-conditions-title"
          title="已选电池的测试条件"
          description="按文件中的原始充电、放电协议和 SOC 区间展示。"
        />
      </div>
      <div className="p-4">
        {selected.length ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {selected.map((row) => {
              const metadata = drawn[row.battery_id]?.metadata ?? null
              const rawSoc = metadata ? metadataText("SOC_interval", metadata.SOC_interval) : null
              return (
                <article
                  key={row.battery_id}
                  className="min-w-0 rounded-lg border border-border bg-background p-3"
                >
                  <h3 className="text-[12.5px] leading-snug font-medium break-all" title={row.file_name}>
                    <span className="text-muted-foreground">{row.source_name} / </span>
                    {displayName(row.file_name)}
                  </h3>
                  <dl className="mt-2.5 flex flex-col gap-2.5">
                    <div className="min-w-0">
                      <dt className="text-xs text-muted-foreground">充电协议</dt>
                      <dd className="mt-1 text-[13px] break-words">
                        <ProtocolValue
                          value={metadata?.charge_protocol}
                          fallback={{
                            stages: row.categories.charge_protocol,
                            control: row.categories.charge_control_kind,
                          }}
                        />
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-xs text-muted-foreground">放电协议</dt>
                      <dd className="mt-1 text-[13px] break-words">
                        <ProtocolValue
                          value={metadata?.discharge_protocol}
                          fallback={{
                            stages: row.categories.discharge_protocol,
                            control: row.categories.discharge_control_kind,
                          }}
                        />
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-xs text-muted-foreground">SOC 区间</dt>
                      <dd className="mt-1 text-[13px] break-words">
                        {rawSoc && rawSoc !== "未提供" ? (
                          <>
                            {row.categories.soc}
                            <span className="text-muted-foreground">（原值 {rawSoc}）</span>
                          </>
                        ) : (
                          row.categories.soc
                        )}
                      </dd>
                    </div>
                  </dl>
                </article>
              )
            })}
          </div>
        ) : (
          <p className="py-8 text-center text-sm text-muted-foreground">添加电池后显示其测试条件。</p>
        )}
      </div>
    </section>
  )
}
