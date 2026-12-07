import { useState } from "react"
import { PageShell } from "@/components/layout"
import { FeatureAnalysis } from "./feature-analysis"
import { FeatureChoice, type FeatureSpace } from "./feature-choice"

export default function DomainShiftPage() {
  const [featureSpace, setFeatureSpace] = useState<FeatureSpace | null>(null)
  return (
    <PageShell>
      {featureSpace ? (
        <FeatureAnalysis featureSpace={featureSpace} onBack={() => setFeatureSpace(null)} />
      ) : (
        <FeatureChoice onSelect={setFeatureSpace} />
      )}
    </PageShell>
  )
}
