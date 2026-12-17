import { Alert, Button, Dropdown, Input, Modal, Select, Tree } from "antd"
import { Database, Ellipsis, Folder, FolderOpen, HardDrive, Plus, RefreshCw, Trash2 } from "lucide-react"
import { useState } from "react"
import type { FileQuery, Source } from "../../../contracts/http/data"
import { count } from "../../ui/format"
import type { Browse } from "./Overview"
import { totals } from "./summary"

interface ResourceProps {
  sources: Source[]
  source?: Source
  options: FileQuery
  refreshing: boolean
  busy: boolean
  onSource: (id: string) => void
  onRegister: () => void
  onRefresh: () => void
  onRemove: () => void
  onClear: () => void
  onBrowse: Browse
}

export function Resources({
  sources,
  source,
  options,
  refreshing,
  busy,
  onSource,
  onBrowse,
  onRegister,
  onRefresh,
  onRemove,
  onClear,
}: ResourceProps) {
  const total = totals(source)
  return (
    <aside aria-label="数据资源" className="resources">
      <header>
        <h2>数据资源</h2>
        <Button
          type="text"
          size="small"
          aria-label="登记服务器目录"
          title="登记服务器目录"
          icon={<Plus size={16} />}
          onClick={onRegister}
          disabled={busy}
        />
        {source && (
          <>
            <Button
              type="text"
              size="small"
              aria-label="刷新索引"
              title="刷新索引"
              icon={<RefreshCw size={14} />}
              onClick={onRefresh}
              loading={refreshing}
              disabled={busy}
            />
            <Dropdown
              trigger={["click"]}
              menu={{
                items: [
                  {
                    key: "remove",
                    label: "移除数据源…",
                    danger: true,
                    icon: <Trash2 size={14} />,
                    onClick: onRemove,
                    disabled: busy,
                  },
                ],
              }}
            >
              <Button
                type="text"
                aria-label="数据源操作"
                title="数据源操作"
                size="small"
                icon={<Ellipsis size={16} />}
              />
            </Dropdown>
          </>
        )}
      </header>
      {source ? (
        <>
          <Select
            value={source.id}
            className="source-picker"
            aria-label="数据源"
            onChange={onSource}
            prefix={<HardDrive size={15} />}
            options={sources.map((item) => ({
              value: item.id,
              label: sources.some((other) => other.name === item.name && other.id !== item.id)
                ? `${item.name} · ${item.id.slice(0, 8)}`
                : item.name,
            }))}
          />
          <div className="tree-scroll">
            <Tree
              key={source.id}
              blockNode
              defaultExpandAll
              showIcon
              selectedKeys={[options.group ? `group:${options.group}` : "all"]}
              onSelect={(_, info) => onBrowse({ group: info.node.key === "all" ? "" : String(info.node.key).slice(6) })}
              treeData={[
                {
                  key: "all",
                  icon: <Database size={15} />,
                  title: (
                    <span className="node-title">
                      <span>全部文件</span>
                      <small>{count(total.files)}</small>
                    </span>
                  ),
                  children: source.groups.map((group) => ({
                    key: `group:${group.name}`,
                    icon: group.name === options.group ? <FolderOpen size={15} /> : <Folder size={15} />,
                    title: (
                      <span className="node-title">
                        <span className="truncate" title={group.name}>
                          {group.name}
                        </span>
                        <small>{count(group.files)}</small>
                      </span>
                    ),
                  })),
                },
              ]}
            />
          </div>
          <footer>
            <button type="button" className="link" onClick={() => onBrowse({ filter: "selected" })}>
              已选 {count(total.selected)} 个文件
            </button>
            <button type="button" className="link" disabled={!total.selected || busy} onClick={onClear}>
              清空
            </button>
          </footer>
        </>
      ) : (
        <div className="empty-tree">尚未登记数据源</div>
      )}
    </aside>
  )
}

interface RegistrationProps {
  suggestedPath: string | null
  error: Error | null
  busy: boolean
  onSubmit: (path: string) => void
  onCancel: () => void
}

export function RegistrationDialog({ suggestedPath, error, busy, onSubmit, onCancel }: RegistrationProps) {
  const [path, setPath] = useState(suggestedPath ?? "")
  const submit = () => {
    if (path.trim() && !busy) onSubmit(path.trim())
  }
  return (
    <Modal
      open
      title="登记服务器目录"
      onCancel={onCancel}
      onOk={submit}
      cancelText="取消"
      okText="登记并扫描"
      okButtonProps={{ disabled: !path.trim() }}
      confirmLoading={busy}
      cancelButtonProps={{ disabled: busy }}
      closable={!busy}
      keyboard={!busy}
      mask={{ closable: !busy }}
      width={530}
    >
      <div className="register-form">
        <label htmlFor="source-root">BatteryLife 根目录</label>
        <Input
          id="source-root"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onPressEnter={submit}
          disabled={busy}
          maxLength={4096}
          prefix={<HardDrive size={16} />}
          placeholder="/data/BatteryLife_Processed"
        />
        <p>
          请输入服务器上的绝对路径。目录内应包含分组子目录，例如 <code>CALCE/*.pkl</code>。可选标签位于{" "}
          <code>Life labels/</code>。
        </p>
        <p>仅登记文件信息和寿命标签。不会复制、修改或解码 PKL 文件。</p>
        {error && !busy && <Alert showIcon type="error" title={error.message} />}
      </div>
    </Modal>
  )
}
