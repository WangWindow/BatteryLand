import { onlineManager, QueryClient } from "@tanstack/react-query"
import { useSyncExternalStore } from "react"
import { serviceChanged, subscribeService } from "./http"

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: true },
    mutations: { retry: false, networkMode: "always" },
  },
})

// The local API works without Internet access. Freeze cached views when a
// different installation takes over the port, keeping local exports available.
onlineManager.setEventListener((setOnline) => {
  setOnline(!serviceChanged())
  return subscribeService(() => {
    setOnline(false)
    void queryClient.cancelQueries()
  })
})

export function useServiceChanged() {
  return useSyncExternalStore(subscribeService, serviceChanged)
}
