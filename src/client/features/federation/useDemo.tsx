import { useMutation, useQueryClient } from "@tanstack/react-query"
import { App } from "antd"
import { useRef } from "react"
import type { Experiment, ValidationSummary } from "../../../contracts/http/experiments"
import { request } from "../../api/http"
import { save, submit } from "../experiments/queries"
import { type ClientSet, type Room, roomExperiment } from "./room"

interface Options {
  onRun?: (id: string) => void
  onClose: () => void
}

export function useDemo({ onRun, onClose }: Options) {
  const cache = useQueryClient()
  const { modal, message } = App.useApp()
  const pending = useRef<{ yaml: string; key: string; experiment: Experiment } | undefined>(undefined)
  const mutation = useMutation({
    mutationFn: async (draft: ReturnType<typeof roomExperiment>) => {
      const { name, yaml } = draft
      const input = { name, yaml }
      await request<ValidationSummary>("experiments/validate", { method: "POST", body: JSON.stringify(input) })
      if (pending.current?.yaml !== yaml) {
        const experiment = await save(input)
        pending.current = { yaml, key: crypto.randomUUID(), experiment }
      }
      const { key, experiment } = pending.current
      return submit(experiment.id, { key, trusted: true, revision: experiment.revision })
    },
    onSuccess: (run) => {
      onRun?.(run.id)
      onClose()
    },
    onSettled: () =>
      Promise.all(
        ["experiments", "runs", "activity", "dataset"].map((key) => cache.invalidateQueries({ queryKey: [key] })),
      ),
    onError: (e) => void message.error(e.message),
  })
  return {
    busy: mutation.isPending,
    failed: mutation.isError && pending.current?.experiment,
    confirm: (clients: ClientSet, room: Room) => {
      if (!onRun) return
      const draft = roomExperiment(clients, room)
      modal.confirm({
        title: "确认数据来源并运行双客户端演示？",
        content: (
          <>
            <p>
              {draft.name} · {room.model} · NVIDIA CUDA
            </p>
            {clients.parts.map((p, i) => (
              <p key={p.id}>
                {clients.names[i]} · {p.dataset} D{p.version}/S{p.split} · 训练 {p.counts.train} 块
              </p>
            ))}
            <p>
              在本机顺序模拟两个客户端，各训练 {room.local} 轮后按训练电芯数聚合，共 {room.rounds} 轮。会读取所选 PKL
              并将配置、权重与结果存入平台。请仅使用可信数据。
            </p>
            <p>Flower {room.strategy} 模拟不提供安全聚合或差分隐私。</p>
          </>
        ),
        okText: "确认并提交",
        cancelText: "取消",
        onOk: () => mutation.mutate(draft),
      })
    },
  }
}
