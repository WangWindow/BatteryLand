import { useQueryClient } from "@tanstack/react-query"
import { App, Input } from "antd"
import { createContext, useContext } from "react"
import type { Reference, Removal } from "../../contracts/http/removal"
import { request } from "../api/http"

export const OpenReference = createContext<(ref: Reference) => void>(() => {})
const labels = { experiment: "实验", run: "运行", model: "模型", weight: "权重", analysis: "域诊断" }

interface RemoveRequest {
  path: string
  label: string
  revision?: number
  onRemoved: () => Promise<unknown>
}

/** Read live dependants on demand. The server rechecks the same selection on confirmation. */
export function useRemoval() {
  const { modal, message } = App.useApp()
  const cache = useQueryClient()
  const open = useContext(OpenReference)
  return async ({ path, label, revision, onRemoved }: RemoveRequest) => {
    let preview: Removal
    try {
      preview = await request<Removal>(`${path}/usage`)
    } catch (error) {
      message.error((error as Error).message)
      return
    }
    const { blocked, name, effects, key } = preview
    if (revision !== undefined && revision !== preview.revision) {
      message.warning("实验已在其他页面更新，请先查看最新修订。")
      void cache.invalidateQueries({ queryKey: ["experiments"] })
      return
    }
    if (blocked.length) {
      const dialog = modal.info({
        title: `暂时无法删除「${name}」`,
        content: (
          <>
            <p>请先更换下列实验的输入、移除引用或等待任务结束。</p>
            <div className="resource-blockers">
              {blocked.map((ref) =>
                ref.kind === "analysis" ||
                (ref.kind === "run" && path === `runs/${ref.id}`) ||
                (ref.kind === "model" && path === `models/${ref.id}`) ? (
                  <span key={ref.id}>{ref.name} · 任务未结束</span>
                ) : (
                  <button
                    type="button"
                    className="link"
                    key={ref.id}
                    onClick={() => {
                      dialog.destroy()
                      open(ref)
                    }}
                  >
                    {labels[ref.kind]} · {ref.name}
                  </button>
                ),
              )}
            </div>
          </>
        ),
        okText: "关闭",
      })
      return
    }
    modal.confirm({
      title: `删除${label}「${name}」？`,
      content: effects.map((effect) => <p key={effect}>{effect}</p>),
      okText: `删除${label}`,
      cancelText: "取消",
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const result = await request<{ cleaned: boolean } | undefined>(path, {
            method: "DELETE",
            body: JSON.stringify({ key }),
          })
          await onRemoved()
          void cache.invalidateQueries({ queryKey: ["logs"] })
          if (result?.cleaned === false) message.warning("记录已删除。部分产物未能清理，重启后将重试。")
          else message.success(`已删除${label}「${name}」`)
        } catch (error) {
          message.error((error as Error).message)
        }
      },
    })
  }
}

export function useRename() {
  const { modal, message } = App.useApp()
  return (path: string, label: string, previous: string, refresh: () => Promise<unknown>) => {
    let name = previous
    const dialog = modal.confirm({
      title: `重命名${label}`,
      icon: null,
      autoFocusButton: null,
      okText: "保存名称",
      cancelText: "取消",
      okButtonProps: { disabled: true },
      content: (
        <Input
          autoFocus
          aria-label={`新${label}名称`}
          defaultValue={previous}
          maxLength={80}
          showCount
          onChange={(event) => {
            name = event.target.value.trim()
            dialog.update({ okButtonProps: { disabled: !name || name === previous } })
          }}
        />
      ),
      onOk: async () => {
        if (!name || name === previous) return
        try {
          await request(path, { method: "PATCH", body: JSON.stringify({ name, previous }) })
          await refresh()
          message.success(`已重命名${label}`)
        } catch (error) {
          message.error((error as Error).message)
          throw error
        }
      },
    })
  }
}
