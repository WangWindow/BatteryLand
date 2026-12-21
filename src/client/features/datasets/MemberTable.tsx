import { Alert, App, Button, Checkbox, Dropdown, Input, Select, Table, type TableColumnsType, Tooltip } from "antd"
import { BarChart3, ChevronDown, Copy, Pin, Search, TriangleAlert } from "lucide-react"
import { useDeferredValue, useMemo, useState } from "react"
import { observationLimit } from "../../../contracts/compute/training"
import type {
  DatasetMember,
  DatasetVersion,
  Role,
  SplitParameters,
  SplitPreview,
} from "../../../contracts/http/datasets"
import { count } from "../../ui/format"
import { useBox } from "../../ui/useBox"
import { choices } from "../data/catalog"
import { available, reasons, relativePath, roleLabels, states } from "./labels"
import { MemberInfo } from "./MemberInfo"
import { memberRows, type Row } from "./members"
import { GroupStats, RoleSummary } from "./PartitionSummary"

const filters = {
  all: "全部成员",
  included: "全部纳入",
  ...roleLabels,
  excluded: "未纳入",
  limiting: "限制观察窗口",
  related: "同组文件",
  pending: "待确认或分配",
  pinned: "手动指定",
  issues: "信号待复核",
  changed: "索引不一致",
}
type Filter = keyof typeof filters
type Choice = Role | "auto"
const inferenceOptions = choices({ auto: "取消指定", test: "测试", excluded: "排除" })
const trainingOptions = choices({ auto: "取消指定", ...roleLabels })

function rowLimit(row: Row) {
  return row.assignment.role === "excluded" ? Infinity : observationLimit(row.records, row.cycles, row.rawLimit)
}
function matches(row: Row, filter: Filter, limit: number) {
  switch (filter) {
    case "all":
      return true
    case "included":
      return row.assignment.role !== "excluded"
    case "limiting":
      return Number.isFinite(limit) && rowLimit(row) === limit
    case "related":
      return row.related > 1
    case "pinned":
      return !!row.pinned
    case "issues":
      return row.problems > 0
    case "changed":
      return row.state !== "current"
    case "pending":
      return ["unassigned", "conflict"].includes(row.assignment.reason)
    default:
      return row.assignment.role === filter
  }
}

interface Props {
  version: DatasetVersion
  members: DatasetMember[]
  preview: SplitPreview
  busy: boolean
  onLocate: (file: DatasetMember) => void
  onFindCells?: () => void
  onAssign?: (pins: SplitParameters["pins"]) => void
}

export function MemberTable({ version, members, preview, busy, onLocate, onAssign, onFindCells }: Props) {
  const inference = preview.parameters.mode === "inference"
  const options = inference ? inferenceOptions : trainingOptions
  const { modal, message } = App.useApp()
  const [search, setSearch] = useState("")
  const text = useDeferredValue(search).trim().toLowerCase()
  const [selectedFilter, setFilter] = useState<Filter>("all")
  const [detail, setDetail] = useState("")
  const [stats, setStats] = useState(false)
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<string[]>([])
  const rows = useMemo(() => memberRows(members, preview, preview.parameters.pins), [members, preview])
  const limit = useMemo(() => rows.reduce((max, row) => Math.min(max, rowLimit(row)), Infinity), [rows])
  const pending = useMemo(() => rows.some((row) => matches(row, "pending", limit)), [rows, limit])
  const filter = selectedFilter === "pending" && !pending ? "all" : selectedFilter
  const filtered = useMemo(
    () =>
      rows.filter(
        (row) =>
          matches(row, filter, limit) &&
          (!text || `${relativePath(row)} ${row.cellId ?? ""} ${row.material}`.toLowerCase().includes(text)),
      ),
    [rows, text, filter, limit],
  )
  const inspect = detail ? rows.find((row) => row.id === detail) : undefined
  function pick(next: Filter) {
    setFilter(next)
    setSelected([])
    setPage(1)
  }

  function assign(ids: string[], choice: Choice, bulk = false) {
    if (!onAssign || busy) return
    const pins = new Map(preview.parameters.pins.map((item) => [item.id, item.role]))
    const affected = new Set(ids)
    for (const id of ids) {
      if (choice === "auto") pins.delete(id)
      else pins.set(id, choice)
    }
    const included = new Set<string>()
    if (choice !== "auto" && choice !== "excluded") {
      for (const row of rows) {
        if (!affected.has(row.id)) continue
        if (!available(row, inference)) {
          message.warning("请先移除所选项中缺少可用信号或所需标签的记录。")
          return
        }
        if (included.has(row.assignment.groupKey)) {
          message.warning("所选项中有相同内容、编号或文件名，请在同组文件中只选择一份。")
          return
        }
        included.add(row.assignment.groupKey)
      }
    }
    let replaced = 0
    for (const row of rows) {
      if (included.has(row.assignment.groupKey) && !affected.has(row.id) && row.pinned && row.pinned !== "excluded") {
        pins.delete(row.id)
        replaced++
      }
    }
    const apply = () => {
      onAssign(Array.from(pins, ([id, role]) => ({ id, role })))
      setSelected([])
    }
    if (!bulk && !replaced) return apply()
    modal.confirm({
      title: choice === "auto" ? "取消这些成员的手动指定？" : `将选中成员设为“${roleLabels[choice]}”？`,
      content: `涉及 ${count(ids.length)} 项。${replaced ? `将解除 ${count(replaced)} 个关联文件的原指定。` : ""}仅更新当前草稿。`,
      okText: "应用",
      cancelText: "取消",
      onOk: apply,
    })
  }
  const box = useBox()
  const narrow = box.width < (onAssign ? 580 : 460)
  const grouped = box.width < (onAssign ? 715 : 590)
  const compact = box.width < (onAssign ? 865 : 710)
  const columns: TableColumnsType<Row> = [
    {
      title: "电芯 / 文件",
      render: (_, row) => (
        <div className="file-cell">
          <button type="button" className="link truncate" title={relativePath(row)} onClick={() => setDetail(row.id)}>
            <span className="truncate">{row.cellId || row.name}</span>
            {grouped ? (
              <small className="truncate context">
                {row.group} · {row.material}
                {narrow && (row.cycles === null ? " · 无标签" : ` · ${count(row.cycles)} 圈`)}
              </small>
            ) : (
              row.cellId && row.name !== `${row.cellId}.pkl` && <span className="truncate context">{row.name}</span>
            )}
          </button>
          {row.related > 1 && (
            <button type="button" className="copies" title="查看关联文件" onClick={() => setDetail(row.id)}>
              <Copy size={12} />
              {row.related}
            </button>
          )}
          {row.state !== "current" && (
            <Tooltip title={states[row.state]}>
              <TriangleAlert className="caution" size={14} />
            </Tooltip>
          )}
        </div>
      ),
    },
    { title: "分组", hidden: grouped, dataIndex: "group", width: 105, ellipsis: true },
    {
      title: "循环记录",
      hidden: filter !== "limiting" || narrow,
      dataIndex: "records",
      width: 94,
      align: "right",
      render: count,
    },
    { title: "正极", hidden: compact || filter === "limiting", dataIndex: "material", width: 88, ellipsis: true },
    {
      title: "EOL (圈)",
      hidden: narrow,
      width: 104,
      align: "right",
      dataIndex: "cycles",
      render: (value) => (value === null ? "—" : count(value)),
      sorter: (a, b) => (a.cycles ?? 0) - (b.cycles ?? 0),
    },
    {
      title: "用途",
      width: narrow ? 76 : 88,
      render: (_, row) => {
        const pending = ["unassigned", "conflict"].includes(row.assignment.reason)
        return (
          <>
            {pending ? (
              <span className="caution">待确认</span>
            ) : (
              <span className="role-text">
                <i className={`fill-${row.assignment.role}`} />
                {roleLabels[row.assignment.role]}
              </span>
            )}
            {grouped && <span className="context">{reasons[row.assignment.reason]}</span>}
          </>
        )
      },
    },
    {
      title: "依据",
      hidden: grouped,
      width: 134,
      render: (_, row) => (
        <span className="context">
          {row.pinned && <Pin size={12} />} {reasons[row.assignment.reason]}
          {!!row.problems && (
            <Tooltip title={`信号有 ${row.problems} 项待复核`}>
              <TriangleAlert size={13} className="caution" />
            </Tooltip>
          )}
        </span>
      ),
    },
  ]
  if (onAssign)
    columns.push({
      title: "手动指定",
      width: narrow ? 96 : 122,
      render: (_, row) =>
        available(row, inference) ? (
          <Select
            size="small"
            disabled={busy}
            className="role-select"
            aria-label={`指定 ${relativePath(row)} 用途`}
            value={row.pinned}
            placeholder={preview.parameters.mode === "manual" ? "未指定" : "自动"}
            options={row.pinned ? options : options.slice(1)}
            onChange={(value) => assign([row.id], value)}
          />
        ) : (
          <span className="context">不可纳入</span>
        ),
    })

  return (
    <>
      {!busy && !!preview.blockers.length && (
        <Alert
          type="warning"
          showIcon
          title={preview.blockers.join(" ")}
          action={
            pending && (filter !== "pending" || search) ? (
              <Button
                size="small"
                onClick={() => {
                  setSearch("")
                  pick("pending")
                }}
              >
                查看待处理文件
              </Button>
            ) : undefined
          }
          description={
            preview.missingCells && onFindCells ? (
              <button type="button" className="link" onClick={onFindCells}>
                查找有 EOL 的电芯并追加版本
              </button>
            ) : undefined
          }
        />
      )}
      {!busy && !!preview.warnings.length && <p className="fine-print">{preview.warnings.join(" ")}</p>}
      <RoleSummary counts={preview.counts} value={filter} onPick={pick} limit={limit} />
      <div ref={box.ref} className="split-bar member-tools">
        <Input
          allowClear
          prefix={<Search size={14} />}
          placeholder="编号、路径或材料"
          aria-label="搜索成员"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setSelected([])
            setPage(1)
          }}
        />
        <Select<Filter>
          aria-label="筛选成员"
          options={choices(filters).filter((opt) => pending || opt.value !== "pending")}
          value={filter}
          onChange={pick}
        />
        <span className="context">{count(filtered.length)} 项</span>
        <span className="spacer" />
        {onAssign && (
          <Dropdown
            disabled={busy || !filtered.length}
            trigger={["click"]}
            menu={{
              items: [
                {
                  key: "all",
                  label: `选择匹配的 ${count(filtered.length)} 项`,
                  onClick: () => setSelected(filtered.map((r) => r.id)),
                },
                { key: "clear", label: "清空勾选", onClick: () => setSelected([]), disabled: !selected.length },
                { type: "divider" },
                ...options.map((o) => ({
                  key: o.value,
                  label: o.label,
                  disabled: !selected.length,
                  onClick: () => assign(selected, o.value as Choice, true),
                })),
              ],
            }}
          >
            <Button>
              批量指定{selected.length ? ` · ${count(selected.length)}` : ""}
              <ChevronDown size={13} />
            </Button>
          </Dropdown>
        )}
        <Button icon={<BarChart3 size={15} />} onClick={() => setStats(true)}>
          划分统计
        </Button>
      </div>
      <Table<Row>
        showSorterTooltip={false}
        size="small"
        className="member-list"
        rowKey="id"
        dataSource={filtered}
        columns={columns}
        tableLayout="fixed"
        scroll={{ x: onAssign ? 333 : 265 }}
        pagination={{
          pageSize: 30,
          showSizeChanger: false,
          hideOnSinglePage: true,
          current: Math.max(1, Math.min(page, Math.ceil(filtered.length / 30))),
          onChange: setPage,
        }}
        rowSelection={
          onAssign
            ? {
                selectedRowKeys: selected,
                preserveSelectedRowKeys: true,
                columnWidth: 36,
                columnTitle: (
                  <Checkbox
                    aria-label={`全选当前范围的 ${count(filtered.length)} 个成员`}
                    title={`全选所有页的 ${count(filtered.length)} 个成员`}
                    checked={filtered.length > 0 && filtered.length === selected.length}
                    indeterminate={selected.length > 0 && selected.length < filtered.length}
                    disabled={busy || !filtered.length}
                    onChange={(e) => setSelected(e.target.checked ? filtered.map((row) => row.id) : [])}
                  />
                ),
                getCheckboxProps: (row) => ({ disabled: busy, "aria-label": `勾选 ${relativePath(row)}` }),
                onChange: (keys) => setSelected(keys.map(String)),
              }
            : undefined
        }
      />
      {inspect && <MemberInfo rows={rows} row={inspect} onClose={() => setDetail("")} onLocate={onLocate} />}
      {stats && (
        <GroupStats
          rows={rows}
          version={version}
          scope={
            filter === "train" || filter === "validation" || filter === "test" || filter === "excluded" ? filter : "all"
          }
          onChange={(value) => {
            setSearch("")
            pick(value === "all" ? "included" : value)
          }}
          onClose={() => setStats(false)}
        />
      )}
    </>
  )
}
