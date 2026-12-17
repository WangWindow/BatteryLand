import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, Button, Drawer, Empty, Input, Pagination, Select, Table, type TableColumnsType, Tag } from "antd"
import { ArrowLeft, Copy, FilterX, Search } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import {
  defaultQuery,
  type FileQuery,
  type IndexedFile,
  pageSize,
  type Selection,
  type Source,
} from "../../../contracts/http/data"
import { count, dateTime, size } from "../../ui/format"
import { filesQuery } from "./queries"
import { totals } from "./summary"

const filters = {
  all: "全部文件",
  matched: "有效寿命标签",
  unmatched: "标签未匹配",
  invalid: "标签值无效",
  duplicates: "跨组同名",
  selected: "已选文件",
} satisfies Record<FileQuery["filter"], string>

interface FileListProps {
  source: Source
  options: FileQuery
  busy: boolean
  onQuery: (next: FileQuery) => void
  onSelect: (change: Selection) => void
}

function labelStatus(file: IndexedFile) {
  if (file.cycles !== null) return <span className="positive">有效</span>
  if (file.labelKey !== null) return <span className="negative">值无效</span>
  return <span className="caution">未匹配</span>
}

function Detail({ file, onClose }: { file: IndexedFile; onClose: () => void }) {
  return (
    <Drawer title="文件信息" open size="min(440px, 95vw)" onClose={onClose}>
      <h2 className="filename">{file.name}</h2>
      <dl className="metadata">
        <dt>数据分组</dt>
        <dd>{file.group}</dd>
        <dt>相对路径</dt>
        <dd>
          <code>
            {file.group}/{file.name}
          </code>
        </dd>
        <dt>文件大小</dt>
        <dd>
          {size(file.bytes)} · {count(file.bytes)} 字节
        </dd>
        <dt>修改时间</dt>
        <dd>{dateTime(file.modifiedAt)}</dd>
        <dt>同名文件</dt>
        <dd>{file.copies} 条路径</dd>
        <dt>索引标识</dt>
        <dd>
          <code>{file.id}</code>
        </dd>
      </dl>
      <h2>寿命标签</h2>
      <dl className="metadata">
        <dt>匹配状态</dt>
        <dd>{labelStatus(file)}</dd>
        <dt>循环次数</dt>
        <dd>{file.cycles === null ? "—" : count(file.cycles)}</dd>
        <dt>原始数值</dt>
        <dd>{file.rawLabel ?? "—"}</dd>
        <dt>标签文件</dt>
        <dd>{file.labelFile ? `Life labels/${file.labelFile}` : "未找到分组标签文件"}</dd>
        <dt>匹配键</dt>
        <dd>{file.labelKey ?? "未匹配"}</dd>
      </dl>
      {file.labelKey && file.labelKey !== file.name && (
        <p className="fine-print">此记录按 Tongji 的文件名别名规则匹配。</p>
      )}
      <p className="fine-print">信息来自上次索引。登记过程未读取 PKL 内容，同名文件也可能属于不同电芯。</p>
    </Drawer>
  )
}

export default function FileList({ source, options, busy, onQuery, onSelect }: FileListProps) {
  const cache = useQueryClient()
  const { data, isLoading, error, refetch } = useQuery(filesQuery(source.id, options))
  const [text, setText] = useState(options.search)
  const [detail, setDetail] = useState<IndexedFile>()
  const tableBox = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState({ width: window.innerWidth, height: 360 })
  const compact = box.width < 540
  const total = totals(source)
  const update = (patch: Partial<FileQuery>) => onQuery({ ...options, page: 1, ...patch })
  useEffect(() => {
    const el = tableBox.current
    if (!el) return
    const observer = new ResizeObserver(() =>
      setBox({ width: el.clientWidth, height: Math.max(120, el.clientHeight - 40) }),
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    setText(options.search)
  }, [options.search])
  useEffect(() => {
    if (text === options.search) return
    const timer = window.setTimeout(() => onQuery({ ...options, search: text, page: 1 }), 250)
    return () => window.clearTimeout(timer)
  }, [text, options, onQuery])
  useEffect(() => {
    if (!data || data.page * pageSize >= data.total) return
    const timer = window.setTimeout(() => {
      void cache.prefetchQuery(filesQuery(source.id, { ...options, page: data.page + 1 }))
    }, 250)
    return () => window.clearTimeout(timer)
  }, [cache, source.id, data, options])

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
          <button type="button" className="link truncate" title={name} onClick={() => setDetail(file)}>
            <span className="truncate">{name}</span>
            {compact && <small className="context truncate">{file.group}</small>}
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
      width: 130,
      sorter: true,
      sortOrder: order("group"),
      ellipsis: true,
      hidden: compact,
    },
    {
      title: compact ? "寿命 (圈)" : "寿命 / 循环",
      dataIndex: "cycles",
      width: compact ? 103 : 116,
      align: "right",
      sorter: true,
      sortOrder: order("cycles"),
      render: (value, file) => (value === null ? (compact ? labelStatus(file) : "—") : count(value)),
    },
    { title: "标签", width: 90, render: (_, file) => labelStatus(file), hidden: compact },
    {
      title: "文件大小",
      hidden: box.width < 750,
      dataIndex: "bytes",
      width: 125,
      align: "right",
      sorter: true,
      sortOrder: order("bytes"),
      render: size,
    },
    {
      title: "修改时间",
      hidden: box.width < 935,
      dataIndex: "modifiedAt",
      width: 186,
      sorter: true,
      sortOrder: order("modifiedAt"),
      render: dateTime,
    },
  ]
  const rows = data?.items ?? []
  const selected = rows.filter((file) => file.selected).map((file) => file.id)
  return (
    <div className="page file-list">
      <div className="page-heading">
        <div className="file-heading">
          <h1>文件目录</h1>
          {options.group && (
            <Tag closable onClose={() => update({ group: "" })}>
              {options.group}
            </Tag>
          )}
        </div>
        <span className="context">当前数据源已选 {count(total.selected)} 个文件</span>
      </div>
      <div className="file-tools">
        <Input
          aria-label="搜索文件名或分组"
          prefix={<Search size={15} />}
          placeholder="搜索文件名或分组"
          maxLength={255}
          value={text}
          allowClear
          onChange={(e) => setText(e.target.value)}
        />
        <Select
          aria-label="筛选文件"
          value={options.filter}
          onChange={(filter) => update({ filter })}
          options={Object.entries(filters).map(([value, label]) => ({ value, label }))}
        />
        <Button
          icon={<FilterX size={15} />}
          onClick={() => {
            setText("")
            onQuery(defaultQuery)
          }}
        >
          重置
        </Button>
      </div>
      {error && (
        <Alert type="error" title={error.message} action={<Button onClick={() => void refetch()}>重试</Button>} />
      )}
      <div className="file-table" ref={tableBox}>
        <Table<IndexedFile>
          rowKey="id"
          size="small"
          loading={isLoading}
          pagination={false}
          columns={columns}
          dataSource={rows}
          tableLayout="fixed"
          scroll={{ y: box.height, scrollToFirstRowOnChange: true }}
          sortDirections={["ascend", "descend", "ascend"]}
          showSorterTooltip={false}
          locale={{
            emptyText: (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有符合条件的文件">
                <Button icon={<ArrowLeft size={14} />} onClick={() => onQuery(defaultQuery)}>
                  查看全部文件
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
            getTitleCheckboxProps: () => ({ disabled: busy, title: "选择本页文件", "aria-label": "选择本页文件" }),
            onChange: (keys) => {
              const ids = rows.filter((item) => keys.includes(item.id) !== item.selected).map((item) => item.id)
              if (ids.length) onSelect({ ids, selected: keys.length > selected.length })
            },
          }}
        />
      </div>
      <footer className="pagination">
        <span>
          共 {count(data?.total ?? 0)} 个文件 <span className="desktop">· 全选仅限本页</span>
        </span>
        <Pagination
          size="small"
          showLessItems
          current={data?.page ?? options.page}
          pageSize={pageSize}
          total={data?.total}
          showSizeChanger={false}
          onChange={(page) => onQuery({ ...options, page })}
        />
      </footer>
      {detail && <Detail file={detail} onClose={() => setDetail(undefined)} />}
    </div>
  )
}
