import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Dropdown, Input, Modal, Spin, Table, Tooltip } from "antd"
import {
  Box,
  Check,
  ChevronDown,
  FolderMinus,
  PackagePlus,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react"
import { useState } from "react"
import {
  type EnvironmentCatalog,
  type Purpose,
  type PythonEntry,
  type PythonPackage,
  packageKey,
  purposeNames,
  purposes,
} from "../../../contracts/http/environments"
import { request } from "../../api/http"
import { useAddress } from "../../ui/address"
import { openPython, openSettings } from "../../workbench/settingsLocation"
import { EnvironmentTools, InterpreterPath, OperationNotice } from "./EnvironmentTools"
import { type Edit, PackageDialog } from "./PackageDialog"
import { active, kindNames, packagesQuery, post, refreshCatalog, roles, useCatalog, useSelection } from "./queries"

interface Props {
  entry: PythonEntry
  catalog: EnvironmentCatalog
}

function Packages({ entry, catalog }: Props) {
  const { data, error, isFetching, refetch } = useQuery(packagesQuery(entry, catalog))
  const [search, filter] = useState("")
  const [edit, setEdit] = useState<Edit>()
  const locked = active(catalog.operation)
  const writable = catalog.canInstall && entry.writable
  const items = data?.filter((pkg) => packageKey(pkg.name).includes(packageKey(search.trim())))
  return (
    <div className="env-packages">
      <div className="env-tools">
        <h2>软件包 {data && <span className="context">{data.length}</span>}</h2>
        <Tooltip title="刷新软件包列表">
          <Button
            type="text"
            size="small"
            aria-label="刷新软件包列表"
            onClick={() => void refetch()}
            loading={isFetching}
            disabled={locked}
            icon={<RefreshCw size={14} />}
          />
        </Tooltip>
        <span className="spacer" />
        {writable && (
          <>
            <Button
              size="small"
              disabled={locked}
              icon={<PackagePlus size={14} />}
              onClick={() => setEdit({ action: "recommend" })}
            >
              安装推荐依赖
            </Button>
            <Button
              size="small"
              type="primary"
              disabled={locked}
              icon={<Plus size={15} />}
              onClick={() => setEdit({ action: "install" })}
            >
              安装软件包
            </Button>
          </>
        )}
      </div>
      {!entry.writable && (
        <p className="fine-print">此环境只读。可以使用已安装的软件包，也可以新建虚拟环境来管理依赖。</p>
      )}
      {error ? (
        <Alert type="error" title={error.message} />
      ) : locked && catalog.operation?.environment === entry.id ? (
        <p className="context">操作结束后将自动刷新软件包。</p>
      ) : (
        <>
          <Input
            aria-label="搜索已安装的软件包"
            value={search}
            onChange={(e) => filter(e.target.value)}
            allowClear
            placeholder="搜索已安装的软件包"
            prefix={<Search size={15} />}
          />
          <Table<PythonPackage>
            size="small"
            loading={isFetching && !data}
            rowKey="name"
            tableLayout="fixed"
            pagination={{ pageSize: 12, hideOnSinglePage: true, showSizeChanger: false, size: "small" }}
            locale={{ emptyText: search ? "没有匹配的软件包" : "当前环境尚未安装软件包" }}
            dataSource={items}
            columns={[
              { title: "名称", dataIndex: "name", render: (name) => <code>{name}</code> },
              { title: "版本", dataIndex: "version", width: "32%" },
              ...(writable
                ? [
                    {
                      title: "操作",
                      width: 112,
                      render: (_value: unknown, pkg: PythonPackage) => (
                        <div className="env-row-actions">
                          <Button
                            size="small"
                            type="link"
                            disabled={locked}
                            onClick={() => setEdit({ action: "upgrade", pkg })}
                          >
                            更新
                          </Button>
                          <Button
                            size="small"
                            type="text"
                            disabled={locked}
                            onClick={() => setEdit({ action: "uninstall", pkg })}
                          >
                            卸载
                          </Button>
                        </div>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </>
      )}
      {edit && <PackageDialog edit={edit} entry={entry} catalog={catalog} onClose={() => setEdit(undefined)} />}
    </div>
  )
}

function EntryDetails({ entry, catalog }: Props) {
  const { message, modal } = App.useApp()
  const cache = useQueryClient()
  const [name, rename] = useState<string>()
  const uses = roles(catalog, entry.id)
  const selection = useSelection()
  const managed = entry.canDeleteFiles
  const busy = active(catalog.operation) || selection.isPending
  const change = useMutation({
    mutationFn: (value: string) => post(`/${entry.id}`, { name: value }, "PATCH"),
    onSuccess: async () => {
      rename(undefined)
      await refreshCatalog(cache)
    },
  })
  const remove = useMutation({
    mutationFn: () => request(`environments/${entry.id}${managed ? "?files=true" : ""}`, { method: "DELETE" }),
    onSuccess: async () => {
      openPython()
      await refreshCatalog(cache)
    },
    onError: (error) => void message.error(error.message),
  })
  const discard = () =>
    modal.confirm({
      title: `${managed ? "删除虚拟环境" : "取消登记"}“${entry.name}”？`,
      content: (
        <>
          <p>
            {managed
              ? "将从计算目录中删除这个环境及其已安装的软件包。数据和实验记录会保留。"
              : "只移除工作台登记，保留原解释器及所有文件。"}
          </p>
          <code className="env-path">{entry.path}</code>
        </>
      ),
      okText: managed ? "删除环境" : "取消登记",
      okButtonProps: { danger: managed },
      cancelText: "返回",
      onOk: () => remove.mutateAsync(),
    })
  function bind(key: Purpose) {
    const previous = catalog.entries.find((item) => item.id === catalog.selected[key])
    const action = () => selection.mutate({ purpose: key, id: previous?.id === entry.id ? null : entry.id })
    if (!previous || previous.id === entry.id) return action()
    modal.confirm({
      title: `切换${purposeNames[key]}解释器？`,
      content: `将从“${previous.name}”切换到“${entry.name}”，其他功能的选择保持不变。`,
      okText: "切换",
      onOk: action,
    })
  }
  return (
    <div className="env-detail">
      <div className="env-tools">
        <strong>{entry.name}</strong>
        <span className="context">
          Python {entry.python} · {kindNames[entry.kind]}
        </span>
        <span className="spacer" />
        <Button
          size="small"
          type="text"
          icon={<Pencil size={14} />}
          disabled={busy}
          onClick={() => {
            change.reset()
            rename(entry.name)
          }}
        >
          重命名
        </Button>
        <Tooltip title={uses.length ? "请先在关联功能中解除所有用途" : undefined}>
          <Button
            size="small"
            type="text"
            icon={managed ? <Trash2 size={14} /> : <FolderMinus size={14} />}
            disabled={busy || uses.length > 0}
            onClick={discard}
          >
            {managed ? "删除环境" : "取消登记"}
          </Button>
        </Tooltip>
      </div>
      <InterpreterPath path={entry.path} />
      <div className="env-tools">
        <Dropdown
          trigger={["click"]}
          menu={{
            items: purposes.map((key) => {
              const assigned = uses.includes(key)
              return {
                key,
                label: (assigned ? "解除关联 · " : "用于 · ") + purposeNames[key],
                disabled: !entry.available && !assigned,
                icon: assigned ? <Check size={14} /> : undefined,
                onClick: () => bind(key),
              }
            }),
          }}
        >
          <Button size="small" disabled={busy}>
            关联功能 <ChevronDown size={13} />
          </Button>
        </Dropdown>
        {uses.length === 0 ? (
          <span className="context">尚未关联</span>
        ) : (
          uses.map((key) => (
            <button type="button" className="link" key={key} onClick={() => openSettings(key)}>
              {purposeNames[key]}
            </button>
          ))
        )}
      </div>
      {selection.error && <p className="negative">{selection.error.message}</p>}
      {entry.available ? (
        <Packages entry={entry} catalog={catalog} />
      ) : (
        <p className="caution">解释器路径不可用。请检查磁盘挂载，或解除关联后重新添加环境。</p>
      )}
      {name !== undefined && (
        <Modal
          open
          title="重命名环境"
          okText="保存"
          onCancel={() => rename(undefined)}
          okButtonProps={{ disabled: !name.trim() || entry.name === name.trim() }}
          confirmLoading={change.isPending}
          onOk={() => change.mutate(name.trim())}
        >
          <Input
            value={name}
            autoFocus
            aria-label="环境显示名称"
            maxLength={64}
            onChange={(e) => rename(e.target.value)}
          />
          <p className="fine-print">只修改显示名称，磁盘路径和功能关联保持不变。</p>
          {change.error && <p className="negative">{change.error.message}</p>}
        </Modal>
      )}
    </div>
  )
}

export default function PythonManager() {
  const { data: catalog, error, refetch } = useCatalog()
  const address = useAddress()
  if (error)
    return <Alert type="error" title={error.message} action={<Button onClick={() => void refetch()}>重试</Button>} />
  if (!catalog) return <Spin size="small" />
  const selected = address.split("/")[2]
  const entry = selected ? catalog.entries.find((item) => item.id === selected) : catalog.entries[0]
  return (
    <div className="env-management">
      <EnvironmentTools catalog={catalog} />
      <p className="fine-print">可在多个功能中复用同一解释器。工作台只在你确认后安装或更改软件包。</p>
      <OperationNotice catalog={catalog} />
      {catalog.entries.length > 0 ? (
        <div className="env-browser">
          <nav className="env-list" aria-label="已登记的 Python 环境">
            {catalog.entries.map((item) => (
              <button
                type="button"
                key={item.id}
                onClick={() => openPython(item.id)}
                aria-current={entry?.id === item.id ? "true" : undefined}
              >
                <Box size={16} />
                <span>
                  <strong>{item.name}</strong>
                  <small>
                    Python {item.python} · {kindNames[item.kind]}
                  </small>
                  {!item.available ? (
                    <small className="caution">路径不可用</small>
                  ) : (
                    <small>
                      {roles(catalog, item.id)
                        .map((role) => purposeNames[role])
                        .join(" · ") || "尚未关联"}
                    </small>
                  )}
                </span>
              </button>
            ))}
          </nav>
          {entry ? (
            <EntryDetails key={entry.id} entry={entry} catalog={catalog} />
          ) : (
            <div className="env-detail context">
              {active(catalog.operation) && selected === catalog.operation?.environment
                ? "正在创建环境，完成后会显示软件包。"
                : "此环境尚未登记或已被移除，请从列表选择。"}
            </div>
          )}
        </div>
      ) : (
        !active(catalog.operation) && (
          <div className="env-intro">
            <h2>选择需要使用的功能</h2>
            <p>浏览目录和编辑配置不需要 Python。已有环境可以直接添加，首次使用也可以从下方选择推荐依赖。</p>
            {purposes.map((key) => (
              <button type="button" key={key} onClick={() => openSettings(key)}>
                <strong>{purposeNames[key]}</strong>
                <span>
                  {key === "reader"
                    ? "NumPy、Polars · 电池信号与分析索引"
                    : key === "inference"
                      ? "ONNX Runtime · CPU 推理"
                      : "PyTorch、Flower · NVIDIA CUDA"}
                </span>
              </button>
            ))}
          </div>
        )
      )}
    </div>
  )
}
