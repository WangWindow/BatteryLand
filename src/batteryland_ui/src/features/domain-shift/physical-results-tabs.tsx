import { useState } from "react"
import type { DomainShiftAnalysis, DomainShiftConfig } from "@/api/types"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { PhysicalDistribution, PhysicalOverview, PhysicalShift, PhysicalSpace } from "./physical-results"

type Tab = "overview" | "space" | "shift" | "distribution"

/**
 * Tabs for a physical-feature analysis. Overview, space and shift render from
 * the stored payload; per-feature distributions are computed on demand, so
 * that tab needs the request config.
 */
export function PhysicalFeatureResults({
  result,
  config,
}: {
  result: DomainShiftAnalysis
  config: DomainShiftConfig
}) {
  const [tab, setTab] = useState<Tab>("overview")
  const tabs: [Tab, string][] = [
    ["overview", "数据概览"],
    ["space", "特征空间"],
    ["shift", "特征差异"],
    ["distribution", "单特征分布"],
  ]

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
      <TabsList variant="line" aria-label="物理特征分析结果" className="mb-4">
        {tabs.map(([value, label]) => (
          <TabsTrigger key={value} value={value} onClick={() => setTab(value)}>
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tab === "overview" && (
        <TabsContent value="overview">
          <PhysicalOverview result={result} />
        </TabsContent>
      )}
      {tab === "space" && (
        <TabsContent value="space">
          <PhysicalSpace result={result} />
        </TabsContent>
      )}
      {tab === "shift" && (
        <TabsContent value="shift">
          <PhysicalShift result={result} />
        </TabsContent>
      )}
      {tab === "distribution" && (
        <TabsContent value="distribution">
          <PhysicalDistribution result={result} config={config} />
        </TabsContent>
      )}
    </Tabs>
  )
}
