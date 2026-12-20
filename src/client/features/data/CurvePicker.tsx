import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Input, Modal, Select, Table } from "antd"
import { ArrowLeftRight, Plus, Search, X } from "lucide-react"
import { useEffect, useState } from "react"
import { defaultQuery, type IndexedFile, pageSize, type Source } from "../../../contracts/http/data"
import { comparisonLimit } from "../../../contracts/http/signals"
import { count } from "../../ui/format"
import type { CurveFile } from "./measurements"
import { filesQuery } from "./queries"

interface Props {
  sources: Source[]
  files: CurveFile[]
  onUpdate: (files: CurveFile[]) => void
}

function Picker({ files, sources, onUpdate, position, close }: Props & { position: number; close: () => void }) {
  const [origin, setOrigin] = useState(files[position]?.sourceId ?? files[0]?.sourceId)
  const [query, setQuery] = useState(defaultQuery)
  const [text, setText] = useState("")
  const source = sources.find((s) => s.id === origin)
  useEffect(() => {
    const timer = setTimeout(
      () => setQuery((q) => (q.search === text.trim() ? q : { ...q, search: text.trim(), page: 1 })),
      220,
    )
    return () => clearTimeout(timer)
  }, [text])
  const { data, error, isFetching } = useQuery({ ...filesQuery(origin ?? "", query), enabled: !!source })
  const add = position === files.length
  const choose = (file: IndexedFile) => {
    if (!source) return
    const next = files.slice()
    next[position] = {
      ...file,
      sourceId: source.id,
      scannedAt: source.scannedAt,
      expected: file.review?.profile ? file.review.digest : undefined,
    }
    onUpdate(next)
    close()
  }
  return (
    <Modal title={add ? "添加对照电池" : "更换电池"} open onCancel={close} footer={null} width={790}>
      <div className="curve-picker-fields">
        <Select
          aria-label="选择数据源"
          value={origin}
          options={sources.map((s) => ({ label: s.name, value: s.id }))}
          onChange={(id) => {
            setOrigin(id)
            setQuery(defaultQuery)
            setText("")
          }}
        />
        <Select
          aria-label="选择文件夹"
          value={query.group}
          showSearch={{ optionFilterProp: "label" }}
          onChange={(group) => setQuery({ ...query, group, page: 1 })}
          options={[
            { label: "全部文件夹", value: "" },
            ...(source?.groups.map((g) => ({ label: g.name, value: g.name })) ?? []),
          ]}
        />
        <Input
          aria-label="查找电池文件"
          prefix={<Search size={14} />}
          value={text}
          maxLength={255}
          placeholder="输入文件名或电池编号"
          allowClear
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      {error && <Alert type="error" title={error.message} />}
      {source && (
        <Table<IndexedFile>
          size="small"
          loading={isFetching}
          dataSource={data?.items ?? []}
          rowKey="id"
          scroll={{ y: "48vh", x: 520 }}
          pagination={{
            current: data?.page ?? query.page,
            total: data?.total ?? 0,
            pageSize,
            showSizeChanger: false,
            showTotal: (n) => `${count(n)} 个文件`,
            onChange: (page) => setQuery({ ...query, page }),
          }}
          onChange={(_, __, sorter, extra) => {
            if (extra.action !== "sort") return
            const primary = Array.isArray(sorter) ? sorter[0] : sorter
            const sort = primary?.field === "group" ? "group" : primary?.field === "cycles" ? "cycles" : "name"
            setQuery({ ...query, sort, order: primary?.order === "descend" ? "desc" : "asc", page: 1 })
          }}
          sortDirections={["ascend", "descend", "ascend"]}
          columns={[
            {
              title: "文件夹",
              dataIndex: "group",
              width: 120,
              sorter: true,
              sortOrder: query.sort === "group" ? (query.order === "asc" ? "ascend" : "descend") : null,
              ellipsis: true,
            },
            {
              title: "电池文件",
              dataIndex: "name",
              sorter: true,
              sortOrder: query.sort === "name" ? (query.order === "asc" ? "ascend" : "descend") : null,
              ellipsis: true,
            },
            {
              title: "EOL / 圈",
              dataIndex: "cycles",
              sorter: true,
              sortOrder: query.sort === "cycles" ? (query.order === "asc" ? "ascend" : "descend") : null,
              width: 112,
              render: (_, f) => (f.cycles === null ? "—" : count(f.cycles)),
            },
            {
              title: "",
              width: 100,
              render: (_, f) => {
                const picked = files.some((item) => item.id === f.id)
                return (
                  <Button size="small" type="link" disabled={picked} onClick={() => choose(f)}>
                    {picked ? "已打开" : add ? "添加对照" : "更换"}
                  </Button>
                )
              },
            },
          ]}
        />
      )}
    </Modal>
  )
}

export function CurvePicker(props: Props) {
  const { files, onUpdate } = props
  const [position, setPosition] = useState<number>()
  return (
    <div className="curve-picker">
      <h1>电池详情</h1>
      <span className="context truncate">
        {files[0]?.group} / {files[0]?.name}
      </span>
      <span className="spacer" />
      <Button size="small" type="text" icon={<ArrowLeftRight size={14} />} onClick={() => setPosition(0)}>
        更换电池
      </Button>
      <Button
        size="small"
        icon={<Plus size={14} />}
        disabled={files.length >= comparisonLimit}
        onClick={() => setPosition(files.length)}
      >
        添加对照电池
      </Button>
      {files.length > 1 && (
        <div className="curve-peers">
          {files.slice(1).map((file, i) => (
            <span key={file.id}>
              <button
                type="button"
                className="link truncate"
                title={`更换 ${file.group}/${file.name}`}
                onClick={() => setPosition(i + 1)}
              >
                {file.name}
              </button>
              <button
                type="button"
                aria-label={`移除对照 ${file.name}`}
                onClick={() => onUpdate(files.filter((f) => f.id !== file.id))}
              >
                <X size={14} />
              </button>
            </span>
          ))}
        </div>
      )}
      {position != null && <Picker {...props} position={position} close={() => setPosition(undefined)} />}
    </div>
  )
}
