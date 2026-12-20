import { queryOptions } from "@tanstack/react-query"
import type { NetronStatus } from "../../../contracts/http/netron"
import { request } from "../../api/http"

export const netronQuery = queryOptions({
  queryKey: ["tools", "netron"],
  queryFn: ({ signal }) => request<NetronStatus>("tools/netron", { signal }),
  retry: false,
})
