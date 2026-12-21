import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, Button, Checkbox, Empty, Pagination, Segmented, Spin } from "antd"
import { ChevronRight, FolderOpen, LayoutGrid, List } from "lucide-react"
import { useEffect, useState } from "react"
import {
  defaultQuery,
  type FileQuery,
  type IndexedFile,
  pageSize,
  type Source,
  selectedFiles,
} from "../../../contracts/http/data"
import { count } from "../../ui/format"
import { CartBar } from "./CartBar"
import { useCurveComparison } from "./CurveComparison"
import { hasFileFilters, scopeTitle } from "./catalog"
import { FileDetails } from "./FileDetails"
import { BatteryTile, FileGrid, FolderTile } from "./FileGrid"
import { FileTable } from "./FileTable"
import { InspectionButton, InspectionProgress } from "./Inspection"
import { filesQuery, type SelectionChange } from "./queries"
import { totals } from "./summary"

interface FileListProps {
  source: Source
  options: FileQuery
  busy: boolean
  visible: boolean
  onQuery: (next: FileQuery) => void
  onSelect: (change: SelectionChange) => void
  onDataset: (id: string) => void
  onPreview: (files: IndexedFile[], cycle?: number) => void
}

type Display = "grid" | "list"

export default function FileList({
  source,
  visible,
  options,
  busy,
  onQuery,
  onSelect,
  onPreview,
  onDataset,
}: FileListProps) {
  const cache = useQueryClient()
  const [detail, setDetail] = useState<IndexedFile>()
  const [display, setDisplay] = useState<Display>(() =>
    !hasFileFilters(options) && options.page > 1 ? "list" : "grid",
  )
  const context = scopeTitle(options)
  const root = !options.group && !context
  const folders = root && display === "grid"
  const { data, isLoading, error, refetch } = useQuery({
    ...filesQuery(source.id, options),
    enabled: visible && !folders,
  })
  const total = totals(source)
  const rows = data?.items ?? []
  const quantity = folders ? total.files : (data?.total ?? 0)
  const selected = folders ? total.selected : (data?.selected ?? 0)
  const outside = root ? 0 : Math.max(0, total.selected - selected)
  const blocked = busy || (!folders && (!data || !!error))
  const full = quantity > 0 && selected === quantity
  const comparison = useCurveComparison({ sourceId: source.id, selected: total.selected, busy, onPreview })
  const openRoot = () => {
    setDisplay("grid")
    onQuery(defaultQuery)
  }
  const selectFolders = (names: string[] | "all", checked: boolean) =>
    onSelect({ folders: names, scannedAt: source.scannedAt, selected: checked })
  const selectAll = (checked: boolean) => {
    if (blocked || !quantity || (checked ? full : !selected)) return
    if (folders) selectFolders("all", checked)
    else if (data) onSelect({ query: options, expected: data.membership, mode: checked ? "add" : "remove" })
  }

  useEffect(() => {
    if (!visible || folders || !data || data.page * pageSize >= data.total) return
    const timer = window.setTimeout(() => {
      void cache.prefetchQuery(filesQuery(source.id, { ...options, page: data.page + 1 }))
    }, 250)
    return () => window.clearTimeout(timer)
  }, [visible, folders, cache, source.id, data, options])

  useEffect(() => {
    if (!visible) return
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "a"
      )
        return
      const target = event.target
      if (
        !(target instanceof Element) ||
        (target !== document.body && !target.closest(".file-list")) ||
        target.closest("input:not([type=checkbox]),textarea,select,[contenteditable=true]") ||
        document.querySelector(".ant-modal-wrap,.ant-drawer-open,.ant-select-open")
      )
        return
      event.preventDefault()
      if (!event.repeat && !full) selectAll(true)
    }
    document.addEventListener("keydown", shortcut)
    return () => document.removeEventListener("keydown", shortcut)
  })

  const scope = context ? "当前结果" : options.group ? "当前文件夹" : "整个数据源"
  const description = `全选${scope}的 ${count(quantity)} 个文件`
  const all = (
    <Checkbox
      checked={full}
      indeterminate={selected > 0 && !full}
      aria-label={description}
      title={`${description} (Ctrl+A)`}
      disabled={blocked || !quantity}
      onChange={(e) => selectAll(e.target.checked)}
    >
      {display === "grid" ? "全选" : undefined}
    </Checkbox>
  )
  const page = data?.page ?? options.page
  return (
    <div className="page file-list">
      <div className="page-heading">
        <div className="file-heading">
          <h1>电池目录</h1>
          <span className="context truncate" title={source.name}>
            {source.name}
          </span>
        </div>
        <div className="file-heading">
          <InspectionButton
            id={source.id}
            disabled={busy}
            context={{ source, query: options, preferSelection: true }}
          />
          {comparison.action}
        </div>
      </div>
      <div className="directory-bar">
        {display === "grid" && all}
        <div className="directory-path">
          <button type="button" className="link" onClick={openRoot} aria-label="返回全部文件夹" title="全部文件夹">
            <FolderOpen size={16} /> 全部文件夹
          </button>
          {options.group && (
            <>
              <ChevronRight size={14} />
              <button
                type="button"
                className="truncate"
                title={options.group}
                onClick={() => onQuery({ ...defaultQuery, group: options.group })}
              >
                {options.group}
              </button>
            </>
          )}
          {(context || (root && !folders)) && (
            <>
              <ChevronRight size={14} />
              <span className="truncate" title={context || "全部文件"}>
                {context || "全部文件"}
              </span>
            </>
          )}
        </div>
        <span className="directory-count">
          {selected > 0 && `已选 ${count(selected)} / `}
          {count(quantity)} 个文件
        </span>
        <span className="spacer" />
        <Segmented<Display>
          aria-label="目录视图"
          value={display}
          onChange={(value) => {
            setDisplay(value)
            if (root && value === "grid") onQuery(defaultQuery)
          }}
          options={[
            { value: "grid", icon: <LayoutGrid size={15} />, label: "图标" },
            { value: "list", icon: <List size={15} />, label: "列表" },
          ]}
        />
      </div>
      {comparison.tray}
      <InspectionProgress id={source.id} onFailed={() => onQuery({ ...defaultQuery, review: "failed" })} />
      {!folders && error && (
        <Alert type="error" title={error.message} action={<Button onClick={() => void refetch()}>重试</Button>} />
      )}
      {folders ? (
        <FileGrid key="folders" label="电池文件夹" busy={busy} onSelect={selectFolders}>
          {source.groups.map((group) => (
            <FolderTile
              key={group.name}
              group={group}
              busy={busy}
              onSelect={(checked) => selectFolders([group.name], checked)}
              onOpen={() => onQuery({ ...defaultQuery, group: group.name })}
            />
          ))}
        </FileGrid>
      ) : display === "list" ? (
        <FileTable
          rows={rows}
          options={options}
          selectAll={all}
          busy={blocked}
          loading={isLoading}
          onSelect={onSelect}
          onQuery={onQuery}
          tools={comparison.tools}
          onOpen={setDetail}
          onRoot={openRoot}
        />
      ) : isLoading ? (
        <div className="center">
          <Spin />
        </div>
      ) : !rows.length ? (
        <div className="center">
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这里还没有文件">
            <Button onClick={openRoot}>返回全部文件夹</Button>
          </Empty>
        </div>
      ) : (
        <FileGrid
          key={`${data?.membership}.${page}`}
          label="电池文件"
          busy={blocked}
          onSelect={(ids, selected) => onSelect({ ids, selected })}
        >
          {rows.map((file) => (
            <BatteryTile
              key={file.id}
              file={file}
              busy={blocked}
              showFolder={!options.group}
              actions={comparison.tools(file)}
              onOpen={() => setDetail(file)}
              onSelect={(selected) => onSelect({ ids: [file.id], selected })}
            />
          ))}
        </FileGrid>
      )}
      <footer className="pagination">
        <span>
          {folders ? `${count(source.groups.length)} 个文件夹` : `${scope} · ${count(quantity)} 个文件`}
          {display === "grid" && <span className="marquee-tip"> · 拖动框选，框内全选时取消 · Alt + 拖动移出</span>}
        </span>
        {!folders && (
          <Pagination
            size="small"
            hideOnSinglePage
            showLessItems
            current={page}
            pageSize={pageSize}
            total={quantity}
            showSizeChanger={false}
            onChange={(page) => onQuery({ ...options, page })}
          />
        )}
      </footer>
      <CartBar
        source={source}
        onSelect={onSelect}
        busy={busy}
        query={options}
        onDataset={onDataset}
        outside={outside}
        visible={visible}
        showSelected={() => onQuery(selectedFiles)}
      />
      {visible && detail && (
        <FileDetails
          key={detail.id}
          sourceId={source.id}
          onOpen={setDetail}
          file={rows.find((row) => row.id === detail.id) ?? detail}
          onClose={() => setDetail(undefined)}
          onPreview={(cycle) => {
            setDetail(undefined)
            onPreview([detail], cycle)
          }}
        />
      )}
    </div>
  )
}
