import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Empty, Select, Spin, Table, Tabs } from "antd"
import { Copy, Download, FileUp, RotateCcw, Trash2, Upload } from "lucide-react"
import { useContext, useState } from "react"
import { scopeLabels } from "../../../contracts/compute/components/catalog"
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
import { OpenReference } from "../../ui/ResourceActions"
import { useResourceSidebar } from "../../workbench/navigation"
import { changeState, componentId, entryQuery, registryQuery, upload } from "./queries"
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
  const snippet = example(item)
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
        <pre>{snippet}</pre>
        {snippet.includes(": null") && <p className="context">请将 null 替换为构造参数的实际值。</p>}
        <p className="context">将片段放入对应实验 YAML，按 Ctrl+Space 补全参数。带 @ 的引用需要已声明的变量或组件。</p>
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
              { title: "类型", dataIndex: "annotation", render: (v?: string) => v || "—" },
              { title: "要求", dataIndex: "required", render: (v: boolean) => (v ? "必填" : "可选") },
              { title: "默认值", dataIndex: "default", render: (v?: string) => v ?? "—" },
            ]}
          />
        ) : (
          <p className="context">没有公开构造参数。</p>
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
  const [dialog, setDialog] = useState<{ current?: Registration }>()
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
  const mutation = useMutation({
    mutationFn: (op: Change) => ("input" in op ? upload(op.input) : changeState(op.item, op.state)),
    onSuccess: async (result) => {
      setRevision(undefined)
      setDialog(undefined)
      onSelect(componentId(result))
      await Promise.all([["components"], ["logs"]].map((queryKey) => client.invalidateQueries({ queryKey })))
      message.success(`${result.type} · ${stateNames[result.state]}`)
    },
    onError: (err) => {
      if (!dialog) message.error(err.message)
      void client.invalidateQueries({ queryKey: ["components"] })
    },
  })
  function change(item: Registration, state: ComponentState) {
    const affected = details.data?.references.length ?? 0
    const apply = () => mutation.mutate({ item, state })
    if (state === "enabled") return apply()
    const action = state === "deleted" ? "删除" : "停用"
    modal.confirm({
      title: `${action}组件 ${item.type}？`,
      content:
        (affected ? `${affected} 个实验仍引用该组件，重新启用前无法提交。` : "") +
        "已提交的任务和快照保留。" +
        (state === "deleted" ? "可从已删除分组恢复。" : ""),
      okText: action,
      cancelText: "取消",
      okButtonProps: { danger: true },
      onOk: apply,
    })
  }
  function showDialog(current?: Registration) {
    mutation.reset()
    setDialog({ current })
  }
  const busy = mutation.isPending
  return (
    <div className="page component-library">
      <div className="page-heading">
        <h1>组件库</h1>
        <span className="context">
          {entries.filter((entry) => entry.state === "enabled").length} 个可用 ·{" "}
          {entries.filter((entry) => entry.origin === "uploaded" && entry.state !== "deleted").length} 个上传
        </span>
        <span className="spacer" />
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
            label: [scopeLabels[c.scope], c.type, stateNames[c.state]].join(" · "),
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
              {scopeLabels[item.scope]} · {item.origin === "uploaded" ? "上传" : "内置"}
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
          <div className="component-row context">
            <code>{item.filename}</code>
            <span>SHA-256</span>
            <code title={item.digest}>{item.digest.slice(0, 16)}</code>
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
                            label: [
                              v.digest === item.digest ? "当前版本" : "历史版本",
                              dateTime(v.updatedAt),
                              v.digest.slice(0, 10),
                            ].join(" · "),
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
                              content: "其他版本会保留，已有实验需重新确认版本。",
                              onOk: () =>
                                mutation.mutate({
                                  input: {
                                    scope: item.scope as UploadInput["scope"],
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
                children: item.references.length ? (
                  item.references.map((ref) => (
                    <div className="component-row" key={ref.id}>
                      <button type="button" className="link" onClick={() => open({ kind: "experiment", ...ref })}>
                        {ref.name}
                      </button>
                    </div>
                  ))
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
