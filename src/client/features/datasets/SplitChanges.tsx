import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Checkbox, Drawer, Select, Spin, Table } from "antd"
import { GitCompare } from "lucide-react"
import { useState } from "react"
import {
  type DatasetDetail,
  type Role,
  type SplitPreview,
  type SplitVersion,
  splitLabel,
} from "../../../contracts/http/datasets"
import { count } from "../../ui/format"
import { relativePath, roleLabels } from "./labels"
import { splitQuery } from "./queries"

interface Props {
  data: DatasetDetail
  saved?: SplitVersion
  current: SplitPreview
}

interface Change {
  file: string
  before: Role
  after: Role
}

function summary({ parameters: p }: SplitPreview) {
  if (p.mode === "inference") return "仅推理"
  if (p.mode === "manual") return "手动分配"
  return `按比例随机 · ${p.ratios.train}% / ${p.ratios.validation}% / ${p.ratios.test}% · Seed ${p.seed} · 指定 ${count(p.pins.length)} 项`
}

function Changes({
  data,
  current,
  saved,
  versions,
  onClose,
}: Props & { versions: SplitVersion[]; onClose: () => void }) {
  const [baseline, setBaseline] = useState(versions[0]?.id ?? "")
  const [onlyTest, setOnlyTest] = useState(false)
  const source = useQuery(splitQuery(data.version.id, baseline))
  const old = new Map(source.data?.assignments.map((item) => [item.id, item.role]))
  const now = new Map(current.assignments.map((item) => [item.id, item.role]))
  const changes: Change[] = []
  for (const row of data.members) {
    const before = old.get(row.id)
    const after = now.get(row.id)
    if (before && after && after !== before) changes.push({ file: relativePath(row), before, after })
  }
  const target = saved ? splitLabel(saved.version, saved.name, data.version.name) : "当前草稿"
  const test = changes.filter((row) => row.before === "test" || row.after === "test")
  const entered = test.filter((row) => row.after === "test").length
  return (
    <Drawer title={`比较划分 · 数据版本 ${data.version.version}`} size="min(625px,96vw)" open onClose={onClose}>
      <div className="file-heading">
        <Select
          value={baseline}
          onChange={setBaseline}
          aria-label="基准划分"
          options={versions.map((v) => ({ value: v.id, label: splitLabel(v.version, v.name, data.version.name) }))}
        />
        <span>→ {target}</span>
      </div>
      {source.error ? (
        <Alert type="error" title={source.error.message} />
      ) : source.data ? (
        <>
          <dl className="metadata">
            <dt>基准划分</dt>
            <dd>{summary(source.data)}</dd>
            <dt>{target}</dt>
            <dd>{summary(current)}</dd>
          </dl>
          <p>
            用途变化 {count(changes.length)} 项。测试集新增 {count(entered)} 项，移出 {count(test.length - entered)}{" "}
            项。
          </p>
          {test.length > 0 && (
            <Alert type="warning" showIcon title="测试成员不同。比较模型时应使用共同的测试成员和相同的观察窗口。" />
          )}
          <p>
            <Checkbox checked={onlyTest} onChange={(event) => setOnlyTest(event.target.checked)}>
              仅看测试集变化
            </Checkbox>
          </p>
          <Table<Change>
            rowKey="file"
            size="small"
            dataSource={onlyTest ? test : changes}
            locale={{ emptyText: "没有对应的用途变化" }}
            pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false }}
            columns={[
              { title: "文件", dataIndex: "file" },
              { title: "基准", width: 82, render: (_, row) => roleLabels[row.before] },
              { title: target, width: 92, render: (_, row) => <strong>{roleLabels[row.after]}</strong> },
            ]}
          />
        </>
      ) : (
        <Spin />
      )}
    </Drawer>
  )
}

export function SplitChanges(props: Props) {
  const [open, setOpen] = useState(false)
  const versions = props.data.splits.filter((v) => v.id !== props.saved?.id)
  if (!versions.length) return null
  return (
    <>
      <Button icon={<GitCompare size={15} />} onClick={() => setOpen(true)}>
        比较划分
      </Button>
      {open && <Changes {...props} versions={versions} onClose={() => setOpen(false)} />}
    </>
  )
}
