import { useMutation, useQueryClient } from "@tanstack/react-query"
import { App, Button } from "antd"
import { Square } from "lucide-react"
import { isEvaluation } from "../../../contracts/http/experiments"
import type { Run } from "../../../contracts/http/runs"
import { request } from "../../api/http"

export function Cancel({ run }: { run: Run }) {
  const { modal, message } = App.useApp()
  const cache = useQueryClient()
  const stop = useMutation({
    mutationFn: () => request<Run>(`runs/${run.id}/cancel`, { method: "POST" }),
    onSuccess: () =>
      Promise.all([
        cache.invalidateQueries({ queryKey: ["runs"] }),
        cache.invalidateQueries({ queryKey: ["experiments"] }),
        cache.invalidateQueries({ queryKey: ["run", run.id] }),
      ]),
    onError: (error) => void message.error(error.message),
  })
  const label = run.state === "queued" ? "取消排队" : "停止运行"
  return (
    <Button
      danger
      loading={stop.isPending || run.state === "stopping"}
      icon={<Square size={13} />}
      onClick={() =>
        modal.confirm({
          title: `${label} R${run.number}？`,
          content: isEvaluation(run.config) ? "运行记录与原模型会保留。" : "运行记录会保留。未完成的权重无法用于评估。",
          okText: label,
          cancelText: "返回",
          okButtonProps: { danger: true },
          onOk: () => stop.mutateAsync(),
        })
      }
    >
      {run.state === "stopping" ? "停止中" : label}
    </Button>
  )
}
