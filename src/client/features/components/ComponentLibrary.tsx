import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Checkbox, Empty, Select, Spin, Table, Tabs, Tooltip } from "antd"
import { Copy, Download, FileUp, RefreshCw, RotateCcw, Trash2, Upload } from "lucide-react"
import { useContext, useState } from "react"
import { taskSpec } from "../../../contracts/compute/components/catalog"
import { constraintText } from "../../../contracts/compute/components/schema"
import type {
  ComponentDetails,
  ComponentState,
  Registration,
  UploadComponent as UploadInput,
} from "../../../contracts/http/components"
import { AsyncView } from "../../ui/AsyncView"
import { download } from "../../ui/download"
import { feature } from "../../ui/feature"
import { dateTime } from "../../ui/format"
import { ArchiveNotice, OpenReference } from "../../ui/ResourceActions"
import { TechnicalValue } from "../../ui/TechnicalValue"
import { useResourceSidebar } from "../../workbench/navigation"
import { changeState, componentId, entryQuery, registryQuery, syncPlatform, upload } from "./queries"
import { example } from "./samples"
import { UploadComponent } from "./UploadComponent"
import "./library.css"

const SourceViewer = feature(() => import("./SourceViewer"))
const stateNames = { enabled: "已启用", disabled: "已停用", deleted: "已删除" }

interface Props {
  id: string
  dark: boolean
  onSelect: (id: string) => void
  onModels: () => void
}

function Details({ item, onModels }: { item: ComponentDetails; onModels: () => void }) {
  const [defaults, setDefaults] = useState(false)
  const snippet = example(item, defaults)
  const { message } = App.useApp()
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      message.success("已复制")
    } catch {
      message.info("浏览器未允许写入剪贴板，请选中文本后复制。")
    }
  }
  return (
    <div className="component-info">
      <section>
        <div className="component-row">
          <h2>YAML 配置</h2>
          <Button size="small" type="text" icon={<Copy size={14} />} onClick={() => copy(snippet)}>
            复制片段
          </Button>
        </div>
        {item.parameters.some((parameter) => !parameter.required && parameter.default !== undefined) && (
          <Checkbox checked={defaults} onChange={(event) => setDefaults(event.target.checked)}>
            包含可选参数默认值
          </Checkbox>
        )}
        <pre>{snippet}</pre>
        {snippet.includes(": null") && <p className="context">请将 null 替换为构造参数的实际值。</p>}
        {item.scope === "model" && (
          <Button size="small" onClick={onModels}>
            查看权重与 ONNX 模型
          </Button>
        )}
      </section>
      <section>
        <div className="component-row">
          <h2>构造参数</h2>
          <span className="context">{item.parameters.length} 项</span>
        </div>
        {item.parameters.length ? (
          <Table
            size="small"
            pagination={false}
            dataSource={item.parameters}
            rowKey="name"
            columns={[
              { title: "参数", dataIndex: "name", render: (name: string) => <code>{name}</code> },
              {
                title: "类型与范围",
                render: (_, parameter) => constraintText(parameter.constraint) || parameter.annotation || "—",
              },
              { title: "要求", dataIndex: "required", render: (v: boolean) => (v ? "必填" : "可选") },
              { title: "默认值", dataIndex: "default", render: (v?: string) => v ?? "—" },
            ]}
          />
        ) : (
          !item.acceptsExtraParams && <p className="context">没有公开构造参数。</p>
        )}
        {item.inherited ? (
          <p className="context">构造函数来自父类，请根据父类签名填写参数。</p>
        ) : (
          item.acceptsExtraParams && (
            <p className="context">可在 params 中传入额外的关键字参数。实际支持的名称以构造函数为准。</p>
          )
        )}
        {!!item.methods?.length && (
          <>
            <h2>调用方法</h2>
            <pre>{item.methods.join("\n")}</pre>
          </>
        )}
      </section>
    </div>
  )
}

type Change = { input: UploadInput } | { item: Registration; state: ComponentState }
export default function ComponentLibrary({ id, dark, onSelect, onModels }: Props) {
  const open = useContext(OpenReference)
  const { modal, message } = App.useApp()
  const sidebar = useResourceSidebar()
  const client = useQueryClient()
  const list = useQuery(registryQuery)
  const entries = list.data ?? []
  const selected =
    entries.find((c) => componentId(c) === id) ??
    entries.find((c) => c.scope === "model" && c.state === "enabled") ??
    entries[0]
  const [dialog, setDialog] = useState<{ current?: ComponentDetails }>()
  const [revision, setRevision] = useState<{ key: string; digest: string }>()
  const digest = revision && revision.key === selected?.key ? revision.digest : undefined
  const details = useQuery({
    ...entryQuery(selected, digest),
    placeholderData: (previous) => (previous?.key === selected?.key ? previous : undefined),
  })
  const item = details.data
  const older =
    !details.isPlaceholderData && item?.versions.find((v) => digest && digest !== item.digest && v.digest === digest)
  const filename = (older || undefined)?.filename ?? item?.filename ?? ""
  const refresh = () =>
    Promise.all([["components"], ["logs"]].map((queryKey) => client.invalidateQueries({ queryKey })))
  const sync = useMutation({
    mutationFn: syncPlatform,
    onSuccess: async ({ count, missing }) => {
      await refresh()
      if (missing.length) message.warning(`请更新以下组件的注册声明：${missing.join("、")}`)
      else message.success(`已同步 ${count} 个 DeepPlatform 组件`)
    },
    onError: (err) => message.error(err.message),
  })
  const mutation = useMutation({
    mutationFn: (op: Change) => ("input" in op ? upload(op.input) : changeState(op.item, op.state)),
    onSuccess: async (result) => {
      setRevision(undefined)
      setDialog(undefined)
      onSelect(componentId(result))
      await refresh()
      message.success(`${result.type} · ${stateNames[result.state]}`)
    },
    onError: (err) => {
      if (!dialog) message.error(err.message)
      void client.invalidateQueries({ queryKey: ["components"] })
    },
  })
  async function change(item: ComponentDetails, state: ComponentState) {
    const apply = () => mutation.mutate({ item, state })
    if (state === "enabled") return apply()
    const latest = await details.refetch()
    if (latest.error || !latest.data || latest.data.key !== item.key) {
      message.error(latest.error?.message ?? "组件已变化，请重新核对。")
      return
    }
    const affected = latest.data.references.length
    const action = state === "deleted" ? "删除" : "停用"
    modal.confirm({
      title: `${action}组件 ${item.type}？`,
      content: (
        <>
          {!!affected && <p>{affected} 个未归档实验使用此组件。草稿需更换组件或重新启用后才能提交。</p>}
          <p>已提交的任务和快照保留。{state === "deleted" && "可从已删除分组恢复。"}</p>
          <ArchiveNotice items={latest.data.archivedReferences} />
        </>
      ),
      okText: action,
      cancelText: "取消",
      okButtonProps: { danger: true },
      onOk: apply,
    })
  }
  function linkedExperiment(ref: ComponentDetails["references"][number]) {
    return (
      <div className="component-row" key={ref.id}>
        <button type="button" className="link" onClick={() => open({ kind: "experiment", ...ref })}>
          {ref.name}
        </button>
      </div>
    )
  }
  function showDialog(current?: ComponentDetails) {
    mutation.reset()
    setDialog({ current })
  }
  const busy = mutation.isPending || sync.isPending
  return (
    <div className="page component-library">
      <div className="page-heading">
        <h1>组件库</h1>
        <span className="context">
          {entries.filter((entry) => entry.state === "enabled").length} 个可用 ·{" "}
          {entries.filter((entry) => entry.origin === "uploaded" && entry.state !== "deleted").length} 个上传
        </span>
        <span className="spacer" />
        <Tooltip title="扫描 DeepPlatform 已安装的源码和注册声明，保留工作台上传的版本。">
          <Button icon={<RefreshCw size={14} />} disabled={busy} loading={sync.isPending} onClick={() => sync.mutate()}>
            同步 DeepPlatform
          </Button>
        </Tooltip>
        <Button icon={<Upload size={15} />} type="primary" onClick={() => showDialog()} disabled={busy}>
          上传组件
        </Button>
      </div>
      {!sidebar && (
        <Select
          className="component-picker"
          showSearch={{ optionFilterProp: "label" }}
          aria-label="选择组件"
          value={selected && componentId(selected)}
          onChange={onSelect}
          options={entries.map((c) => ({
            value: componentId(c),
            label: [c.scope, c.type, stateNames[c.state]].join(" · "),
          }))}
        />
      )}
      {(list.error || details.error) && (
        <Alert
          type="error"
          title={list.error?.message ?? details.error?.message}
          action={<Button onClick={() => client.invalidateQueries({ queryKey: ["components"] })}>重试</Button>}
        />
      )}
      {list.isPending || details.isLoading ? <Spin /> : !selected && <Empty description="尚未登记组件" />}
      {item && (
        <>
          <div className="component-row heading">
            <h2>{item.type}</h2>
            <Button
              aria-label="复制组件名"
              size="small"
              type="text"
              icon={<Copy size={14} />}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(item.type)
                  message.success("已复制组件名")
                } catch {
                  message.info("请直接选中组件名复制。")
                }
              }}
            />
            <span className="context">
              {item.scope} · {item.origin === "uploaded" ? "上传" : "内置"}
            </span>
            <span className={item.state === "enabled" ? "positive" : "negative"}>{stateNames[item.state]}</span>
            <span className="spacer" />
            {item.origin === "uploaded" && item.state !== "deleted" && (
              <Button disabled={busy} icon={<FileUp size={14} />} onClick={() => showDialog(item)}>
                更新源码
              </Button>
            )}
            <Button disabled={busy} onClick={() => change(item, item.state === "enabled" ? "disabled" : "enabled")}>
              {item.state === "enabled" ? "停用" : item.state === "deleted" ? "恢复并启用" : "启用"}
            </Button>
            {item.state !== "deleted" && (
              <Button disabled={busy} danger icon={<Trash2 size={14} />} onClick={() => change(item, "deleted")}>
                删除
              </Button>
            )}
          </div>
          {item.summary && <p className="component-summary">{item.summary}</p>}
          {item.scope === "task" && !taskSpec(item.type, entries) && (
            <Alert type="info" title="该任务已在 DeepPlatform 注册，当前工作台实验没有对应的运行流程。" />
          )}
          <div className="component-row context">
            <code>{item.filename}</code>
            {item.channels && <span>通道顺序 · {item.channels.join("、")}</span>}
            {item.capabilities?.includes("federated") && <span>支持联邦模拟</span>}
            {item.members.length > 1 && <span>同文件注册项 · {item.members.join("、")}</span>}
            <TechnicalValue value={item.digest} label="查看源码 SHA-256" />
            {item.updatedAt && <span>更新于 {dateTime(item.updatedAt)}</span>}
          </div>
          <Tabs
            key={componentId(item)}
            destroyOnHidden
            items={[
              { key: "config", label: "配置与参数", children: <Details item={item} onModels={onModels} /> },
              {
                key: "source",
                label: "源码与版本",
                children: (
                  <>
                    <div className="component-row">
                      {item.versions.length > 0 && (
                        <Select
                          className="component-version"
                          value={digest ?? item.digest}
                          aria-label="选择源码版本"
                          options={item.versions.map((v) => ({
                            value: v.digest,
                            label: [v.digest === item.digest ? "当前版本" : "历史版本", dateTime(v.updatedAt)].join(
                              " · ",
                            ),
                          }))}
                          onChange={(digest) => setRevision({ key: item.key, digest })}
                        />
                      )}
                      <code>{filename}</code>
                      <span>只读</span>
                      <span className="spacer" />
                      {older && item.state !== "deleted" && (
                        <Button
                          disabled={busy}
                          icon={<RotateCcw size={14} />}
                          onClick={() =>
                            modal.confirm({
                              title: "将所选源码恢复为当前版本？",
                              content: `将同时恢复 ${item.members.join("、")}。其他版本会保留，已有草稿需重新确认版本。`,
                              onOk: () =>
                                mutation.mutate({
                                  input: {
                                    filename,
                                    key: item.key,
                                    source: item.source,
                                  },
                                }),
                            })
                          }
                        >
                          恢复为当前版本
                        </Button>
                      )}
                      <Button
                        disabled={details.isPlaceholderData}
                        icon={<Download size={14} />}
                        onClick={() => download(filename, item.source, "text/plain")}
                      >
                        下载源码
                      </Button>
                    </div>
                    {details.isPlaceholderData ? (
                      <Spin />
                    ) : (
                      <>
                        <p className="context">
                          SHA-256 · <code>{(older || undefined)?.digest ?? item.digest}</code>
                        </p>
                        <AsyncView label="源码">
                          <SourceViewer dark={dark} source={item.source} filename={filename} />
                        </AsyncView>
                      </>
                    )}
                  </>
                ),
              },
              {
                key: "references",
                label: `关联实验 · ${item.references.length}`,
                children:
                  item.references.length || item.archivedReferences.length ? (
                    <>
                      {item.references.map(linkedExperiment)}
                      {!!item.archivedReferences.length && (
                        <details className="archive-notice">
                          <summary>已归档 · {item.archivedReferences.length}</summary>
                          <div className="tree-branch">{item.archivedReferences.map(linkedExperiment)}</div>
                        </details>
                      )}
                    </>
                  ) : (
                    <Empty description="暂无实验引用此组件" />
                  ),
              },
            ]}
          />
        </>
      )}
      {dialog && (
        <UploadComponent
          current={dialog.current}
          registry={entries}
          example={older ? undefined : item}
          saving={busy}
          error={mutation.error}
          onSubmit={(input) => mutation.mutate({ input })}
          onCancel={() => {
            if (!busy) setDialog(undefined)
          }}
        />
      )}
    </div>
  )
}
