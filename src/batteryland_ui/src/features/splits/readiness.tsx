import { TriangleAlert } from "lucide-react"
import type { ReactNode } from "react"
import type { Schema } from "@/api/types"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"

/**
 * Why a dataset cannot be used for training. The same warning is shown by the
 * dataset detail and by the merge preview so both describe readiness identically.
 */
export function SplitReadinessAlert({
  executionReady,
  resolution,
  hint,
}: {
  executionReady: boolean
  resolution: Schema["ImportResolution"]
  hint?: ReactNode
}) {
  if (executionReady) return null
  return (
    <Alert className="border-warning/30 bg-warning/10 [&>svg]:text-warning">
      <TriangleAlert aria-hidden="true" />
      <AlertTitle className="text-warning">当前无法用于训练</AlertTitle>
      <AlertDescription className="text-warning/90">
        {resolution.missing > 0 && `缺少 ${resolution.missing} 个文件。`}
        {resolution.ambiguous > 0 && `有 ${resolution.ambiguous} 个文件名对应多个电池。`}
        {resolution.duplicates > 0 && `有 ${resolution.duplicates} 个重复成员。`}
        {resolution.manifest_missing && "内置划分清单已不存在。"}
        {(resolution.issues ?? []).some((issue) => issue.status === "empty_partition") && "存在空分组。"}
        {hint}
      </AlertDescription>
    </Alert>
  )
}
