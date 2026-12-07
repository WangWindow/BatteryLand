import { ArrowLeft } from "lucide-react"
import { Link } from "react-router-dom"
import { usePageTitle } from "@/components/common"
import { Button } from "@/components/ui/button"

/** Fallback for unknown addresses; every real route matches above it. */
export function NotFound() {
  usePageTitle("页面不存在")
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="text-base font-semibold">页面不存在</h1>
      <p className="text-sm text-muted-foreground">这个地址没有对应的页面。</p>
      <Button asChild variant="outline">
        <Link to="/data">
          <ArrowLeft aria-hidden="true" />
          返回数据页
        </Link>
      </Button>
    </div>
  )
}
