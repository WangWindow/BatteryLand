import { useQuery } from "@tanstack/react-query"
import { Info } from "lucide-react"
import { Link } from "react-router-dom"
import { api } from "../../api/client"
import { Alert, AlertDescription } from "../../components/ui/alert"
import { qk } from "../../lib/query-keys"

/**
 * One inline hint for the pages where the demo needs a running federated
 * server.  It never blocks the page; it only points at the server page.
 */
export function FederatedServerNotice() {
  const status = useQuery({
    queryKey: qk.federatedServer(),
    queryFn: ({ signal }) => api.federatedServerStatus(signal),
    staleTime: 0,
  })
  const state = status.data?.status
  if (state !== "stopped" && state !== "failed") return null
  return (
    <Alert className="border-warning/30 bg-warning/10">
      <Info aria-hidden="true" />
      <AlertDescription className="text-current">
        联邦服务端未启动，启动实验前请先启动服务端。
        <Link to="/federated/server" className="ml-1 font-medium underline underline-offset-3">
          前往服务端
        </Link>
      </AlertDescription>
    </Alert>
  )
}
