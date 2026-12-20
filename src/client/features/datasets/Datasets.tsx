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
import { datasetQuery, datasetsQuery, latestVersions } from "./queries"
import { type DraftState, SplitEditor } from "./SplitEditor"
import { SplitList } from "./SplitList"
import { type BrowseDirectory, Restore, VersionInfo } from "./Versions"
import "./datasets.css"

interface Props {
  versionId?: string
  focus?: { version: string; split: string }
  onPredict: (id: string) => void
  onExperiment: (version: string, split: string, name: string) => void
  onFocused: () => void
  onVersion: (id: string) => void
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

export default function Datasets({
  versionId,
  onVersion,
  onBrowse,
  onStart,
  focus,
  onFocused,
  onExperiment,
  onPredict,
}: Props) {
  const sidebar = useResourceSidebar()
  const versions = useQuery(datasetsQuery)
  const list = versions.data ?? []
  const version = list.find((v) => v.id === versionId) ?? list[0]
  const current = useQuery(datasetQuery(version?.id ?? ""))
  const { data } = current
  const [sessions, setSessions] = useState<Record<string, DraftState>>({})
  useEffect(() => {
    if (!focus) return
    setSessions((items) => ({ ...items, [focus.version]: { ...items[focus.version], splitId: focus.split } }))
    onFocused()
  }, [focus, onFocused])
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
  const created = ({ version, split }: CreatedMerge) => {
    setSessions((items) => ({ ...items, [version]: { splitId: split } }))
    onVersion(version)
  }
  const importDataset = <ImportDataset onBrowse={onBrowse} onCreated={created} />
  if (!version)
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
  const datasets = latestVersions(list)
  const history = list.filter((v) => v.datasetId === version.datasetId)
  const session = sessions[version.id] ?? {}
  const change = (next: DraftState) => setSessions((items) => ({ ...items, [version.id]: next }))
  const startExperiment = (id: string) => onExperiment(version.id, id, version.name)
  const missing = data?.members.filter((f) => f.state !== "current").length
  return (
    <div className="page datasets">
      {error && <Alert type="error" title={error.message} />}
      <div className="split-bar dataset-heading">
        <h1>数据集</h1>
        {sidebar || datasets.length === 1 ? (
          <strong className="truncate" title={version.name}>
            {version.name}
          </strong>
        ) : (
          <Select
            className="dataset-picker"
            aria-label="数据集"
            showSearch={{ optionFilterProp: "label" }}
            value={version.datasetId}
            options={datasets.map((v) => ({ value: v.datasetId, label: v.name }))}
            onChange={(id) => {
              const target = list.find((v) => v.datasetId === id)
              if (target) onVersion(target.id)
            }}
          />
        )}
        {sidebar || history.length === 1 ? (
          <span className="context">
            数据版本 {version.version} · {count(version.files)} 个文件{sessions[version.id]?.draft ? " ●" : ""}
          </span>
        ) : (
          <Select
            className="version-picker"
            aria-label="数据集版本"
            value={version.id}
            onChange={onVersion}
            options={history.map((v) => ({
              value: v.id,
              label: `数据版本 ${v.version} · ${count(v.files)} 个文件${sessions[v.id]?.draft ? " ●" : ""}`,
            }))}
          />
        )}
        <ManageResource
          version={version}
          multiple={history.length > 1}
          onRemoved={(group) => {
            setSessions((current) => {
              const next = { ...current }
              if (group) for (const item of history) delete next[item.id]
              else delete next[version.id]
              return next
            })
            const next = group
              ? list.find((v) => v.datasetId !== version.datasetId)
              : (history.find((v) => v.id !== version.id) ?? list.find((v) => v.id !== version.id))
            if (next) onVersion(next.id)
          }}
        />
        <span className="spacer" />
        {importDataset}
        {list.some((v) => v.splits > 0) && <MergeSplits onCreated={created} />}
        {data && <Restore data={data} onBrowse={onBrowse} />}
        {data && <VersionInfo key={version.id} data={data} versions={history} onBrowse={onBrowse} />}
        <Button icon={<Plus size={14} />} onClick={onStart}>
          新建数据集
        </Button>
      </div>
      <div className="dataset-meta context">
        <span>
          {version.sourceName} · {dateTime(version.createdAt)}
        </span>
        <span>{count(version.contents)} 块电芯</span>
        <span>有效 EOL · {count(version.labelled)} 块</span>
        {data && <DatasetFolders key={version.id} members={data.members} />}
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
        session.splitId === undefined ? (
          <SplitList
            data={data}
            state={session}
            onChange={change}
            onExperiment={startExperiment}
            onPredict={onPredict}
          />
        ) : (
          <SplitEditor
            key={version.id}
            data={data}
            state={session}
            onChange={change}
            onPredict={onPredict}
            onExperiment={startExperiment}
            onFindCells={() => onBrowse(version.sourceId, { filter: "matched" })}
            onLocate={(file) => onBrowse(file.sourceId, { group: file.group, search: file.name })}
          />
        )
      ) : (
        <Spin />
      )}
    </div>
  )
}
