import { Alert, Button, Dropdown, Input, Modal, Select, Tree } from "antd"
import { Database, Ellipsis, Folder, FolderOpen, HardDrive, Plus, RefreshCw, Trash2, Upload } from "lucide-react"
import { useState } from "react"
import type { Source } from "../../../contracts/http/data"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { count } from "../../ui/format"
import type { Browse } from "./Overview"
import { totals } from "./summary"

const UploadDialog = feature(() => import("./UploadDialog"))

interface ResourceProps {
  sources: Source[]
  source?: Source
  group?: string
  refreshing: boolean
  busy: boolean
  onSource: (id: string) => void
  onRegister: () => void
  onRefresh: () => void
  onRemove: () => void
  onBrowse: Browse
}

export function Resources({
  sources,
  source,
  group: currentGroup,
  refreshing,
  busy,
  onSource,
  onBrowse,
  onRegister,
  onRefresh,
  onRemove,
}: ResourceProps) {
  const total = totals(source)
  return (
    <aside aria-label="数据资源" className="resources">
      <header>
        <h2>数据资源</h2>
        <Button
          type="text"
          size="small"
          aria-label="添加数据源"
          title="登记服务器目录或上传本机文件"
          icon={<Plus size={16} />}
          onClick={onRegister}
          disabled={busy}
        />
        {source && (
          <>
            <Button
              type="text"
              size="small"
              aria-label="刷新目录索引"
              title="刷新文件清单和寿命标签。电芯分析索引请在概览中建立。"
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
                    label: source.origin === "upload" ? "移除上传副本…" : "移除数据源…",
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
            prefix={source.origin === "upload" ? <Upload size={15} /> : <HardDrive size={15} />}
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
              selectedKeys={currentGroup === undefined ? [] : [currentGroup ? `group:${currentGroup}` : "all"]}
              onSelect={(_, info) => onBrowse({ group: info.node.key === "all" ? "" : String(info.node.key).slice(6) })}
              treeData={[
                {
                  key: "all",
                  icon: <Database size={15} />,
                  title: (
                    <span className="node-title">
                      <span>全部文件夹</span>
                      <small>{count(total.files)}</small>
                    </span>
                  ),
                  children: source.groups.map((group) => ({
                    key: `group:${group.name}`,
                    icon: group.name === currentGroup ? <FolderOpen size={15} /> : <Folder size={15} />,
                    title: (
                      <span className="node-title">
                        <span className="truncate" title={group.name}>
                          {group.name}
                        </span>
                        <small
                          title={`已选 ${count(group.selected)} / ${count(group.files)} 个文件`}
                          className={group.selected ? "folder-count-selected" : undefined}
                        >
                          {group.selected > 0 && `${count(group.selected)} / `}
                          {count(group.files)}
                        </small>
                      </span>
                    ),
                  })),
                },
              ]}
            />
          </div>
        </>
      ) : (
        <div className="empty-tree">尚未登记数据源</div>
      )}
    </aside>
  )
}

interface RegistrationProps {
  windows: boolean
  suggestedPath: string | null
  error: Error | null
  busy: boolean
  onSubmit: (path: string) => void
  onAdded: (id: string) => void
  onCancel: () => void
}

export function RegistrationDialog({
  windows,
  suggestedPath,
  error,
  busy,
  onSubmit,
  onCancel,
  onAdded,
}: RegistrationProps) {
  const [path, setPath] = useState(suggestedPath ?? "")
  const [upload, setUpload] = useState(false)
  if (upload)
    return (
      <AsyncView label="文件上传">
        <UploadDialog onCancel={onCancel} onAdded={onAdded} onBack={() => setUpload(false)} />
      </AsyncView>
    )
  const submit = () => {
    const source = windows ? path.trim().replace(/^"(.+)"$/, "$1") : path.trim()
    if (source && !busy) onSubmit(source)
  }
  return (
    <Modal
      open
      title="添加数据源"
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
          placeholder={windows ? "D:\\BatteryLife_Processed" : "/data/BatteryLife_Processed"}
        />
        <p>
          {windows
            ? "请粘贴运行 BatteryLand 的电脑上的文件夹路径，可在资源管理器中复制为路径。"
            : "请输入服务器上的绝对路径。"}
          目录内应包含分组子目录，例如 <code>CALCE/*.pkl</code>。可选标签位于 <code>Life labels/</code>。
        </p>
        <p>仅登记文件信息和寿命标签。查看曲线或建立分析索引时会解析 PKL，请只使用可信来源。</p>
        <Button icon={<Upload size={15} />} disabled={busy} onClick={() => setUpload(true)}>
          上传本机文件…
        </Button>
        {error && !busy && <Alert showIcon type="error" title={error.message} />}
      </div>
    </Modal>
  )
}
