import { useQuery } from "@tanstack/react-query"
import { useSearchParams } from "react-router-dom"
import { api } from "@/api/client"
import type { Battery } from "@/api/types"
import { Empty, ErrorNotice, Loading } from "@/components/common"
import { PageHeader, PageShell } from "@/components/layout"
import { BatteryPicker } from "@/features/battery-detail/battery-picker"
import BatteryDetailView from "@/features/battery-detail/detail-view"
import { qk } from "@/lib/query-keys"

export default function BatteryDetailPage() {
  const [params, setParams] = useSearchParams()
  const batteryId = params.get("battery")?.trim()
  const sources = useQuery({
    queryKey: qk.sources(),
    queryFn: ({ signal }) => api.sources(signal),
    enabled: !batteryId,
  })

  function openBattery(battery: Battery) {
    const next = new URLSearchParams(params)
    next.set("battery", battery.id)
    setParams(next, { replace: true })
  }

  if (batteryId)
    return <BatteryDetailView key={batteryId} batteryId={batteryId} onChangeBattery={openBattery} />

  return (
    <PageShell>
      <PageHeader title="电池详情" />
      <ErrorNotice error={sources.error} />
      {sources.isPending ? (
        <Loading label="正在读取数据来源" />
      ) : !sources.data?.items.length ? (
        <Empty title="还没有可浏览的数据来源">
          <p className="text-sm text-muted-foreground">等待后台完成数据目录扫描后即可选择电池。</p>
        </Empty>
      ) : (
        <BatteryPicker sources={sources.data.items} onSelect={openBattery} />
      )}
    </PageShell>
  )
}
