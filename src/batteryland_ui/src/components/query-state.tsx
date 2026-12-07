import type { ReactNode } from "react"
import { ErrorNotice, Loading } from "@/components/common"

/**
 * The loading/empty/error triad used by list and picker queries. The error
 * notice sits above the resolved state, matching the pages this replaces.
 */
export function QueryState({
  pending,
  error,
  empty,
  children,
  loadingLabel,
  onRetry,
}: {
  pending: boolean
  error?: unknown
  empty?: ReactNode
  children?: ReactNode
  loadingLabel?: string
  onRetry?: () => void
}) {
  return (
    <>
      <ErrorNotice error={error} onRetry={onRetry} />
      {pending ? <Loading label={loadingLabel} /> : empty ? empty : children}
    </>
  )
}
