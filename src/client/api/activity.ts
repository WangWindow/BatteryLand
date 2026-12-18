import { queryOptions } from "@tanstack/react-query"
import type { Activity } from "../../contracts/http/system"
import { request } from "./http"

export const activityQuery = queryOptions({
  queryKey: ["runs", "activity"],
  queryFn: ({ signal }) => request<Activity>("activity", { signal }),
})
