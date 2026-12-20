import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Empty, Select, Spin } from "antd"
import { FolderOpen, Plus } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import type { DatasetMember } from "../../../contracts/http/datasets"
import type { CreatedMerge } from "../../../contracts/http/merge"
import { count, dateTime } from "../../ui/format"
import { useResourceSidebar } from "../../workbench/navigation"
import { ImportDataset } from "./ImportDataset"
import { ManageResource } from "./ManageResource"
import { MergeSplits } from "./Merge"
import { datasetQuery, datasetsQuery, partitionItems, selectedPartition } from "./queries"
import { type DraftState, SplitEditor } from "./SplitEditor"
import { type BrowseDirectory, Restore, VersionInfo } from "./Versions"
import "./datasets.css"

interface Props {
  versionId?: string
  splitId?: string
  onPredict: (id: string) => void
  onExperiment: (version: string, split: string, name: string) => void
  onVersion: (id: string, split?: string) => void
  onBrowse: BrowseDirectory
  onStart: () => void
}

function DatasetFolders({ members }: { members: DatasetMember[] }) {
  const [expanded, setExpanded] = useState(false)
  const folders = useMemo(() => {
    const sources = new Set(members.map((m) => m.sourceId))
    const groups = new Map<string, { name: string; count: number }>()
    for (const { sourceId, sourceName, group } of members) {
      const key = `${sourceId}/${group}`
      const entry = groups.get(key)
      if (entry) entry.count++
      else groups.set(key, { name: sources.size > 1 ? `${sourceName}/${group}` : group, count: 1 })
    }
    return Array.from(groups, ([key, entry]) => ({ key, ...entry })).sort((a, b) => b.count - a.count)
  }, [members])
  return (
    <div className="split-bar dataset-folders">
      <span className="context">来源文件夹</span>
      {(expanded ? folders : folders.slice(0, 4)).map((folder) => (
        <span key={folder.key}>
          {folder.name} · {count(folder.count)} 块
        </span>
      ))}
      {folders.length > 4 && (
        <button type="button" className="link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "收起" : `展开其余 ${count(folders.length - 4)} 个文件夹`}
        </button>
      )}
    </div>
  )
}

export default function Datasets({ versionId, onVersion, onBrowse, onStart, splitId, onExperiment, onPredict }: Props) {
  const sidebar = useResourceSidebar()
  const versions = useQuery(datasetsQuery)
  const list = versions.data ?? []
  const entries = partitionItems(list)
  const entry = selectedPartition(entries, versionId, splitId)
  const version = entry?.version
  const current = useQuery(datasetQuery(version?.id ?? ""))
  const { data } = current
  const [sessions, setSessions] = useState<Record<string, DraftState>>({})
  const dirty = Object.values(sessions).some((s) => !!s.draft)
  useEffect(() => {
    if (!dirty) return
    const prevent = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", prevent)
    return () => window.removeEventListener("beforeunload", prevent)
  }, [dirty])
  const error = versions.error ?? current.error
  if (error && !data)
    return (
      <Alert
        type="error"
        title={error.message}
        action={<Button onClick={() => void (versions.error ? versions.refetch() : current.refetch())}>重试</Button>}
      />
    )
  if (versions.isLoading)
    return (
      <div className="center">
        <Spin />
      </div>
    )
  const created = ({ version, split }: CreatedMerge) => onVersion(version, split)
  const importDataset = <ImportDataset onBrowse={onBrowse} onCreated={created} />
  if (!entry || !version)
    return (
      <div className="center">
        <Empty description="还没有数据集">
          <p className="fine-print">在文件目录选择电芯，建立分析索引后保存数据集。</p>
          <div className="split-bar">
            {importDataset}
            <Button type="primary" icon={<FolderOpen size={16} />} onClick={onStart}>
              选择文件
            </Button>
          </div>
        </Empty>
      </div>
    )
  const history = list.filter((v) => v.datasetId === version.datasetId)
  const session = sessions[entry.id] ?? { splitId: entry.split?.id }
  const change = (next: DraftState) => {
    setSessions((items) => {
      const updated = { ...items }
      if (next.draft) updated[entry.id] = next
      else delete updated[entry.id]
      return updated
    })
    if (!next.draft && next.splitId !== entry.split?.id) onVersion(version.id, next.splitId)
  }
  const startExperiment = (id: string) => onExperiment(version.id, id, entry.label)
  const missing = data?.members.filter((f) => f.state !== "current").length
  return (
    <div className="page datasets">
      {error && <Alert type="error" title={error.message} />}
      <div className="split-bar dataset-heading">
        {sidebar || entries.length === 1 ? (
          <h1 className="truncate" title={entry.label}>
            {entry.label}
          </h1>
        ) : (
          <Select
            className="dataset-picker"
            aria-label="选择数据划分"
            showSearch={{ optionFilterProp: "label" }}
            value={entry.id}
            options={entries.map(({ id, label }) => ({ value: id, label }))}
            onChange={(id) => {
              const selected = entries.find((item) => item.id === id)
              if (selected) onVersion(selected.version.id, selected.split?.id)
            }}
          />
        )}
        {session.draft && <span className="context">未保存</span>}
        <span className="spacer" />
        {importDataset}
        {entries.some((i) => i.split) && <MergeSplits onCreated={created} />}
        <Button icon={<Plus size={14} />} onClick={onStart}>
          新建数据集
        </Button>
      </div>
      <div className="dataset-meta context" key={`metadata-${version.id}`}>
        <span>
          {version.sourceName} · {dateTime(version.createdAt)}
        </span>
        <span>{count(version.contents)} 块电芯</span>
        <span>有效 EOL · {count(version.labelled)} 块</span>
        <span className="spacer" />
        {data && <Restore data={data} onBrowse={onBrowse} />}
        {data && <VersionInfo data={data} versions={history} onBrowse={onBrowse} />}
        <ManageResource
          version={version}
          multiple={history.length > 1}
          onRemoved={(group) => {
            const removed = (v: typeof version) => (group ? v.datasetId === version.datasetId : v.id === version.id)
            setSessions((items) => {
              const next = { ...items }
              for (const row of entries) if (removed(row.version)) delete next[row.id]
              return next
            })
            const next = entries.find((i) => !removed(i.version))
            onVersion(next?.version.id ?? "", next?.split?.id)
          }}
        />
        {data && <DatasetFolders members={data.members} />}
      </div>
      {!!missing && (
        <Alert
          type="warning"
          showIcon
          title={
            data?.sourcePresent
              ? `有 ${count(missing)} 项与当前索引不一致，查看和划分使用保存时的记录。`
              : "来源目录已移除。历史记录仍可查看和导出，原文件不可用。"
          }
        />
      )}
      {data ? (
        <SplitEditor
          key={entry.id}
          data={data}
          state={session}
          onChange={change}
          onPredict={onPredict}
          onExperiment={startExperiment}
          onFindCells={() => onBrowse(version.sourceId, { filter: "matched" })}
          onLocate={(file) => onBrowse(file.sourceId, { group: file.group, search: file.name })}
        />
      ) : (
        <Spin />
      )}
    </div>
  )
}
