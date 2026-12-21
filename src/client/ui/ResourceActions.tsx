import { useQueryClient } from "@tanstack/react-query"
import { App, Input } from "antd"
import { createContext, useContext } from "react"
import type { Reference, Removal } from "../../contracts/http/removal"
import { request } from "../api/http"
import { dateTime } from "./format"

export const OpenReference = createContext<(ref: Reference) => void>(() => {})
const labels = { experiment: "实验", run: "实验任务", model: "模型", weight: "权重", analysis: "域诊断" }

export function ArchiveNotice({ items }: { items: Pick<Reference, "id" | "name">[] }) {
  if (!items.length) return null
  return (
    <details className="archive-notice">
      <summary>{items.length} 个归档实验曾使用此项，已有结果和产物保留</summary>
      <div className="resource-blockers">
        {items.map((item) => (
          <span key={item.id}>{item.name}</span>
        ))}
      </div>
    </details>
  )
}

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
    const { blocked, archived, name, effects, key } = preview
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
            <p>下列项目仍在使用它。可更换草稿输入、归档关联实验或等待任务结束。</p>
            <div className="resource-blockers">
              {blocked.map((ref) =>
                ref.kind === "analysis" || (ref.kind === "model" && path === `models/${ref.id}`) ? (
                  <span key={ref.id}>
                    {ref.name} · 任务未结束{ref.at && ` · ${dateTime(ref.at)}`}
                  </span>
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
                    {ref.at && ` · ${dateTime(ref.at)}`}
                  </button>
                ),
              )}
            </div>
            <ArchiveNotice items={archived} />
          </>
        ),
        okText: "关闭",
      })
      return
    }
    modal.confirm({
      title: `删除${label}「${name}」？`,
      content: (
        <>
          {effects.map((effect) => (
            <p key={effect}>{effect}</p>
          ))}
          <ArchiveNotice items={archived} />
        </>
      ),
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
          if (archived.length) void cache.invalidateQueries({ queryKey: ["experiments"] })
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
  return (path: string, label: string, previous: string, refresh: () => Promise<unknown>, display = previous) => {
    let name = display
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
          defaultValue={display}
          maxLength={80}
          showCount
          onChange={(event) => {
            name = event.target.value.trim()
            dialog.update({ okButtonProps: { disabled: !name || name === display || name.length > 80 } })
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
