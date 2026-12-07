import { ArrowLeft, RefreshCw, TriangleAlert } from "lucide-react"
import { Link, useRouteError } from "react-router-dom"
import { Button } from "../components/ui/button"

/**
 * Route-level error boundary: an unexpected render error shows this card with
 * a retry and a way back, instead of a blank page.
 */
export function RouteError() {
  const error = useRouteError()
  const message = error instanceof Error ? error.message : String(error ?? "")
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-6 text-center">
      <TriangleAlert className="size-8 text-warning" aria-hidden="true" />
      <div className="flex flex-col gap-1">
        <h1 className="text-base font-semibold">页面出现了一点问题</h1>
        <p className="max-w-md text-sm text-muted-foreground">
          这个页面没有正常渲染。可以重试，或先回到数据页继续其他工作。
        </p>
        {message && <p className="max-w-md break-all text-xs text-muted-foreground">{message}</p>}
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button onClick={() => window.location.reload()}>
          <RefreshCw aria-hidden="true" />
          重试
        </Button>
        <Button asChild variant="outline">
          <Link to="/data">
            <ArrowLeft aria-hidden="true" />
            返回数据页
          </Link>
        </Button>
      </div>
    </div>
  )
}
