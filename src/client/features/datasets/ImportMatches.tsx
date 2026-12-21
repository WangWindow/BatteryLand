import { Select, Table } from "antd"
import type { ImportIssue, ImportRequest } from "../../../contracts/http/splitImport"
import { roleLabels } from "./labels"
import type { BrowseDirectory } from "./Versions"

interface Props {
  issues: ImportIssue[]
  entries: ImportRequest["entries"]
  selection: Record<number, string>
  onSelect: (index: number, id: string) => void
  onBrowse?: BrowseDirectory
}

export function ImportMatches({ issues, entries, selection, onSelect, onBrowse }: Props) {
  return (
    <Table<ImportIssue>
      size="small"
      rowKey="index"
      dataSource={issues}
      tableLayout="fixed"
      pagination={{ pageSize: 5, showSizeChanger: false, hideOnSinglePage: true }}
      columns={[
        {
          title: "清单文件",
          width: "34%",
          render: (_, row) => {
            const entry = entries[row.index]
            return (
              <>
                {row.file}
                {entry && <div className="context">{roleLabels[entry.role]}</div>}
              </>
            )
          },
        },
        {
          title: "匹配情况",
          render: (_, row) => (
            <>
              <div>{row.reason}</div>
              {row.options.length > 1 && (
                <Select
                  aria-label={`${row.file} 的来源`}
                  style={{ width: "100%" }}
                  placeholder="选择来源"
                  value={selection[row.index]}
                  showSearch={{ optionFilterProp: "label" }}
                  options={row.options.map((option) => ({
                    value: option.id,
                    label: [
                      option.source,
                      option.path,
                      option.issue ?? (option.cycles == null ? "无 EOL" : `EOL ${option.cycles}`),
                    ].join(" · "),
                    disabled: !!option.issue,
                  }))}
                  onChange={(id) => onSelect(row.index, id)}
                />
              )}
              {onBrowse &&
                row.options
                  .filter((option) => option.issue || row.options.length === 1)
                  .map((option) => (
                    <div key={option.id}>
                      <button
                        type="button"
                        className="link"
                        onClick={() =>
                          onBrowse(option.sourceId, {
                            group: option.path.slice(0, -row.file.length - 1),
                            search: row.file,
                          })
                        }
                      >
                        {option.source} · {option.path}
                      </button>
                    </div>
                  ))}
            </>
          ),
        },
      ]}
    />
  )
}
