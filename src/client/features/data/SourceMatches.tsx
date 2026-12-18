import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Drawer, Table } from "antd"
import { ArrowRight } from "lucide-react"
import type { SourceMatch } from "../../../contracts/http/catalog"
import type { FileQuery, Source } from "../../../contracts/http/data"
import { request } from "../../api/http"
import { count, size } from "../../ui/format"
import { scopeTitle } from "./catalog"

interface Props {
  sources: Source[]
  query: FileQuery
  onClose: () => void
  onBrowse: (id: string, query: FileQuery) => void
}

export default function SourceMatches({ sources, query, onBrowse, onClose }: Props) {
  const params = new URLSearchParams({ ...query, page: "1" })
  const {
    data = [],
    error,
    isLoading,
  } = useQuery({
    queryKey: ["source-matches", query],
    queryFn: ({ signal }) => request<SourceMatch[]>(`library/matches?${params}`, { signal }),
    staleTime: 0,
  })
  const byId = new Map(sources.map((s) => [s.id, s]))
  return (
    <Drawer title="匹配的数据源" open onClose={onClose} size="min(790px,98vw)">
      <div className="file-heading">
        <strong>
          {count(data.reduce((n, item) => n + item.files, 0))} 个文件 · {data.length} 个来源
        </strong>
        <span>{[query.group, scopeTitle(query)].filter(Boolean).join(" · ")}</span>
      </div>
      <p className="fine-print">按文件路径计数，已建索引数量含副本。打开目录可选择电池，其他数据源的选择会保留。</p>
      {error && <Alert type="error" title={error.message} />}
      <Table<SourceMatch>
        rowKey="id"
        dataSource={data}
        size="small"
        loading={isLoading}
        pagination={{ hideOnSinglePage: true, pageSize: 25, showSizeChanger: false }}
        scroll={{ x: 610 }}
        columns={[
          {
            title: "数据源",
            render: (_, row) => (
              <span>
                {byId.get(row.id)?.name ?? "来源已移除"}{" "}
                {byId.get(row.id)?.issue && <span className="caution">索引待更新</span>}
              </span>
            ),
          },
          { title: "文件数", dataIndex: "files", align: "right", render: count, sorter: (a, b) => a.files - b.files },
          { title: "已建索引", dataIndex: "reviewed", align: "right", render: count },
          { title: "有效标签", dataIndex: "matched", align: "right", render: count },
          { title: "大小", dataIndex: "bytes", align: "right", render: size },
          {
            title: "操作",
            width: 108,
            render: (_, row) => (
              <Button
                size="small"
                type="link"
                disabled={!byId.has(row.id)}
                onClick={() => onBrowse(row.id, query)}
                aria-label={`打开 ${byId.get(row.id)?.name} 目录`}
              >
                打开目录
                <ArrowRight size={13} />
              </Button>
            ),
          },
        ]}
      />
    </Drawer>
  )
}
