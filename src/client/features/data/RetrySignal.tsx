import { useMutation, useQueryClient } from "@tanstack/react-query"
import { App, Button } from "antd"
import { RequestError, request } from "../../api/http"
import type { SignalSource } from "./useSignalWindow"

/** Only retry an expired preview against the exact bytes originally opened. */
export function RetrySignal({ source, error }: { source: SignalSource; error: Error }) {
  const { message } = App.useApp()
  const cache = useQueryClient()
  const restore = error instanceof RequestError && error.code === "preview_expired"
  const { sourceId, fileId, digest } = source
  const retry = useMutation({
    mutationFn: async () => {
      if (restore) {
        await request(`sources/${sourceId}/files/${fileId}/preview?restore=1`, {
          method: "POST",
          body: JSON.stringify({ expected: digest }),
        })
        void cache.invalidateQueries({ queryKey: ["reader"] })
      }
      await cache.refetchQueries({
        queryKey: ["signal", sourceId, fileId, digest],
        type: "active",
        predicate: (q) => q.state.status === "error",
      })
    },
    onError: (error) => void message.error(error.message),
  })
  return (
    <Button size="small" loading={retry.isPending} onClick={() => retry.mutate()}>
      {restore ? "重新读取原文件" : "重试"}
    </Button>
  )
}
