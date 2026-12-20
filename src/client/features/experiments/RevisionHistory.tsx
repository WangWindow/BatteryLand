import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Drawer, Segmented, Select, Space, Spin } from "antd"
import { Copy, History } from "lucide-react"
import { useState } from "react"
import { partitionLabel } from "../../../contracts/http/datasets"
import type { Experiment, Revision } from "../../../contracts/http/experiments"
import { request } from "../../api/http"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { count, dateTime } from "../../ui/format"

const ConfigEditor = feature(() => import("../../editor/ConfigEditor"))
const actions = {
  create: "新建",
  edit: "保存",
  archive: "归档",
  restore: "还原",
  retained: "旧版保留",
  run: "从运行找回",
} satisfies Record<Revision["action"], string>

interface Props {
  saved: Experiment
  current: { name: string; yaml: string }
  dark: boolean
  locked: boolean
  onClose: () => void
  onLoad: (name: string, yaml: string, copy: boolean) => void
  onRun: (id: string) => void
}

export default function RevisionHistory({ saved, current, dark, locked, onClose, onLoad, onRun }: Props) {
  const [selected, setSelected] = useState<number>()
  const [view, setView] = useState("对比草稿")
  const path = `experiments/${saved.id}/revisions`
  const records = useQuery({
    queryKey: ["experiments", saved.id, "revisions", saved.revision],
    queryFn: ({ signal }) => request<Revision[]>(path, { signal }),
    staleTime: 0,
  })
  const list = records.data ?? []
  const latest = list[0]
  const dirty = current.yaml !== saved.yaml || current.name !== saved.name
  const item =
    list.find((r) => r.revision === selected) ??
    (!dirty && latest?.revision === saved.revision ? list[1] : undefined) ??
    latest
  const content = useQuery({
    queryKey: ["revision", saved.id, item?.revision],
    queryFn: ({ signal }) => request<{ yaml: string }>(`${path}/${item?.revision}`, { signal }),
    enabled: !!item,
    staleTime: Infinity,
  })
  const error = records.error ?? content.error
  const yaml = content.data?.yaml
  const identical = yaml === current.yaml && (!item?.name || item.name === current.name)
  const outdated = latest !== undefined && latest.revision !== saved.revision
  const load = (copy: boolean) => {
    if (!item || !yaml) return
    const title = item.name ?? current.name
    onLoad(copy ? `${title.slice(0, 65)} · 修订 ${item.revision} 副本`.slice(0, 80) : title, yaml, copy)
  }
  return (
    <Drawer
      open
      onClose={onClose}
      title="实验修订历史"
      size="min(1180px,98vw)"
      footer={
        <Space wrap>
          <Button
            type="primary"
            disabled={!yaml || locked || outdated || identical}
            icon={<History size={15} />}
            onClick={() => load(false)}
          >
            载入此修订
          </Button>
          <Button disabled={!yaml} icon={<Copy size={15} />} onClick={() => load(true)}>
            用此修订新建
          </Button>
          <span className="context">
            {outdated
              ? "实验已更新，请先载入最新修订。"
              : saved.archived
                ? "归档实验可用于新建副本。"
                : "先载入草稿。保存后生成新修订，已有运行保持原样。"}
          </span>
        </Space>
      }
    >
      {error && (
        <Alert
          type="error"
          title={error.message}
          action={<Button onClick={() => void (records.error ? records : content).refetch()}>重试</Button>}
        />
      )}
      {item && (
        <>
          <div className="experiment-row">
            <Select<number>
              aria-label="选择历史修订"
              style={{ width: "min(420px,80vw)" }}
              showSearch={{ optionFilterProp: "label" }}
              value={item.revision}
              onChange={setSelected}
              options={list.map((r) => ({
                value: r.revision,
                label: `修订 ${r.revision} · ${actions[r.action]} · ${dateTime(r.at)} · ${r.model}`,
              }))}
            />
            <Segmented value={view} onChange={setView} options={["对比草稿", "查看原文"]} />
            <span className="spacer" />
            {item.runId && (
              <button className="link" type="button" onClick={() => item.runId && onRun(item.runId)}>
                {count(item.runs)} 次运行 · 打开 R{item.runNumber}
              </button>
            )}
          </div>
          <p className="fine-print">
            {partitionLabel(item)} · {item.name ?? "未保留当时的实验名"}
            {view === "对比草稿" && ` → ${current.name}（${dirty ? "当前草稿" : `修订 ${saved.revision}`}）`}
            {view === "对比草稿" && yaml === current.yaml && " · YAML 内容一致"}
          </p>
          {item.action === "run" && (
            <p className="fine-print">此修订来自旧运行，时间为首次提交时间。载入时沿用当前实验名。</p>
          )}
          {latest && latest.revision > list.length && (
            <p className="fine-print">旧版未保存部分中间修订，仅列出可找回的配置。</p>
          )}
          {yaml !== undefined && (
            <AsyncView label="修订内容">
              <ConfigEditor
                text={view === "查看原文" ? yaml : current.yaml}
                original={view === "查看原文" ? undefined : yaml}
                dark={dark}
              />
            </AsyncView>
          )}
        </>
      )}
      {(records.isLoading || content.isLoading) && (
        <div className="center">
          <Spin />
          读取修订内容…
        </div>
      )}
    </Drawer>
  )
}
