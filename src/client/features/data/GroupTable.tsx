import { Table } from "antd"
import type { Group, Source } from "../../../contracts/http/data"
import { count, size } from "../../ui/format"
import type { Browse } from "./Overview"

export default function GroupTable({ source, onBrowse }: { source: Pick<Source, "groups">; onBrowse: Browse }) {
  return (
    <Table<Group>
      className="group-table"
      size="small"
      rowKey="name"
      dataSource={source.groups}
      pagination={{ pageSize: 50, hideOnSinglePage: true, showSizeChanger: false }}
      scroll={{ x: 620 }}
      columns={[
        {
          title: "分组",
          dataIndex: "name",
          render: (name) => (
            <button type="button" className="link" onClick={() => onBrowse({ group: name })}>
              {name}
            </button>
          ),
        },
        { title: "文件数", dataIndex: "files", align: "right", sorter: (a, b) => a.files - b.files, render: count },
        {
          title: "有效标签",
          dataIndex: "matched",
          align: "right",
          sorter: (a, b) => a.matched - b.matched,
          render: count,
        },
        { title: "未匹配", align: "right", render: (_, row) => count(row.files - row.matched - row.invalid) },
        { title: "值无效", dataIndex: "invalid", align: "right", render: count },
        { title: "同名文件", dataIndex: "duplicates", align: "right", render: count },
        { title: "总大小", dataIndex: "bytes", align: "right", sorter: (a, b) => a.bytes - b.bytes, render: size },
      ]}
    />
  )
}
