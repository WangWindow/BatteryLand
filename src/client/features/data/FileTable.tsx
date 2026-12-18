import { Button, Empty, Table, type TableColumnsType } from "antd"
import { ArrowLeft, Copy } from "lucide-react"
import type { ReactNode } from "react"
import type { FileQuery, IndexedFile, Selection } from "../../../contracts/http/data"
import { count, dateTime, size } from "../../ui/format"
import { useBox } from "../../ui/useBox"
import { labelStatus, reviewStatus } from "./FileDetails"
import { quantity } from "./measurements"

interface TableProps {
  rows: IndexedFile[]
  options: FileQuery
  loading: boolean
  busy: boolean
  selectAll: ReactNode
  onSelect: (change: Selection) => void
  onRoot: () => void
  onOpen: (file: IndexedFile) => void
  onQuery: (query: FileQuery) => void
  tools: (file: IndexedFile) => ReactNode
}

/** Column sorting changes the display order only. The header acts on the full directory. */
export function FileTable({
  rows,
  options,
  loading,
  busy,
  selectAll,
  onSelect,
  onRoot,
  onOpen,
  onQuery,
  tools,
}: TableProps) {
  const box = useBox()
  const narrow = box.width < 472
  const compact = box.width < 648
  const update = (patch: Partial<FileQuery>) => onQuery({ ...options, page: 1, ...patch })
  const order = (field: FileQuery["sort"]) =>
    options.sort === field ? (options.order === "asc" ? "ascend" : "descend") : null
  const columns: TableColumnsType<IndexedFile> = [
    {
      title: "文件名",
      dataIndex: "name",
      sorter: true,
      sortOrder: order("name"),
      render: (name: string, file) => (
        <div className="file-cell">
          <button type="button" className="link truncate" title={name} onClick={() => onOpen(file)}>
            <span className="truncate">{name}</span>
            {compact && (
              <small className="context truncate">
                {file.group}
                {narrow && <> · {reviewStatus(file.review)}</>}
              </small>
            )}
          </button>
          {file.copies > 1 && (
            <span className="copies" title={`同一数据源中有 ${file.copies} 个同名文件`}>
              <Copy size={12} />
              {file.copies}
            </span>
          )}
        </div>
      ),
    },
    {
      title: "分组",
      dataIndex: "group",
      width: 108,
      sorter: true,
      sortOrder: order("group"),
      ellipsis: true,
      hidden: compact,
    },
    {
      title: narrow ? "寿命" : compact ? "寿命 (圈)" : "寿命 / 循环",
      dataIndex: "cycles",
      width: narrow ? 80 : compact ? 103 : 116,
      align: "right",
      sorter: true,
      sortOrder: order("cycles"),
      render: (value, file) => (value === null ? (compact ? labelStatus(file) : "—") : count(value)),
    },
    { title: "标签", width: 78, render: (_, file) => labelStatus(file), hidden: compact },
    {
      title: "信号质量",
      hidden: narrow,
      width: 96,
      render: (_, file) => (
        <button type="button" className="link" onClick={() => onOpen(file)} title={`查看 ${file.name} 检查信息`}>
          {reviewStatus(file.review)}
        </button>
      ),
    },
    {
      title: "正极 / 容量",
      width: 155,
      hidden: box.width < 805,
      ellipsis: true,
      render: (_, file) =>
        file.review?.profile ? (
          `${file.review.material} · ${quantity(file.review.profile.metadata.nominalAh, "Ah")}`
        ) : (
          <span className="context">—</span>
        ),
    },
    {
      title: "文件大小",
      hidden: box.width < 930,
      dataIndex: "bytes",
      width: 112,
      align: "right",
      sorter: true,
      sortOrder: order("bytes"),
      render: size,
    },
    {
      title: "修改时间",
      hidden: box.width < 1120,
      dataIndex: "modifiedAt",
      width: 186,
      sorter: true,
      sortOrder: order("modifiedAt"),
      render: dateTime,
    },
    {
      title: "曲线",
      width: narrow ? 66 : 76,
      align: "center",
      render: (_, file) => tools(file),
    },
  ]

  const selected = rows.filter((file) => file.selected).map((file) => file.id)
  return (
    <div className="file-table" ref={box.ref}>
      <Table<IndexedFile>
        rowKey="id"
        size="small"
        loading={loading}
        pagination={false}
        columns={columns}
        dataSource={rows}
        tableLayout="fixed"
        scroll={{ x: 300, y: Math.max(120, box.height - 40), scrollToFirstRowOnChange: true }}
        sortDirections={["ascend", "descend", "ascend"]}
        showSorterTooltip={false}
        locale={{
          emptyText: (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这里还没有文件">
              <Button icon={<ArrowLeft size={14} />} onClick={onRoot}>
                返回全部文件夹
              </Button>
            </Empty>
          ),
        }}
        onChange={(_, __, sorter) => {
          if (!Array.isArray(sorter) && sorter.field)
            update({ sort: sorter.field as FileQuery["sort"], order: sorter.order === "descend" ? "desc" : "asc" })
        }}
        rowSelection={{
          selectedRowKeys: selected,
          columnWidth: 38,
          getCheckboxProps: (file) => ({ disabled: busy, "aria-label": `选择 ${file.group}/${file.name}` }),
          columnTitle: selectAll,
          onChange: (keys) => {
            const ids = rows.filter((item) => keys.includes(item.id) !== item.selected).map((item) => item.id)
            if (ids.length) onSelect({ ids, selected: keys.length > selected.length })
          },
        }}
      />
    </div>
  )
}
