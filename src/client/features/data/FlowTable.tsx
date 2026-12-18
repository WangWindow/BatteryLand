import { Table } from "antd"
import { count } from "../../ui/format"
import { type Dimension, type Distribution, dimensions } from "./flows"
import type { Browse } from "./Overview"

export default function FlowTable({
  rows,
  mode,
  onBrowse,
}: {
  rows: Distribution[]
  mode: Dimension
  onBrowse: Browse
}) {
  return (
    <Table<Distribution>
      className="group-table"
      size="small"
      rowKey={(row) => JSON.stringify(row.path.map((c) => c.query))}
      dataSource={rows}
      pagination={{ pageSize: 50, hideOnSinglePage: true, showSizeChanger: false }}
      scroll={{ x: 520 }}
      columns={[
        ...dimensions[mode].map((title, index) => ({
          title,
          render: (_: unknown, row: Distribution) => {
            const item = row.path[index]
            return (
              item && (
                <button className="link" type="button" onClick={() => onBrowse(item.query)}>
                  {item.text}
                </button>
              )
            )
          },
        })),
        {
          title: "文件数",
          dataIndex: "files",
          align: "right",
          sorter: (a, b) => a.files - b.files,
          render: (files, row) => (
            <button
              className="link"
              type="button"
              onClick={() => onBrowse({ ...row.path[0].query, ...row.path[1].query, ...row.path[2].query })}
            >
              {count(files)}
            </button>
          ),
        },
      ]}
    />
  )
}
