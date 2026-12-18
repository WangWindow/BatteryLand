import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Select, Spin } from "antd"
import { Boxes, Copy, FolderInput, PackagePlus, Plus } from "lucide-react"
import { useState } from "react"
import {
  type EnvironmentCatalog,
  extraNames,
  type Purpose,
  purposeNames,
  type TrainingExtra,
  trainingExtras,
} from "../../../contracts/http/environments"
import type { EnvironmentStatus } from "../../../contracts/http/signals"
import { request } from "../../api/http"
import { openPython } from "../../workbench/settingsLocation"
import { CreateDialog, RegisterDialog, Requirements } from "./EnvironmentDialogs"
import { PackageDialog } from "./PackageDialog"
import { active, kindNames, refreshCatalog, useSelection } from "./queries"
import "./environments.css"

export function InterpreterPath({ path }: { path: string }) {
  const { message } = App.useApp()
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(path)
      void message.success("已复制解释器路径")
    } catch {
      void message.warning("无法写入剪贴板，可选中路径手动复制。")
    }
  }
  return (
    <div className="env-location">
      <code className="env-path" title={path}>
        {path}
      </code>
      <Button
        type="text"
        size="small"
        icon={<Copy size={14} />}
        aria-label="复制解释器路径"
        title="复制解释器路径"
        onClick={() => void copy()}
      />
    </div>
  )
}

export function OperationNotice({ catalog, purpose }: { catalog: EnvironmentCatalog; purpose?: Purpose }) {
  const cache = useQueryClient()
  const { message } = App.useApp()
  const [dismissed, dismiss] = useState<string>()
  const cancel = useMutation({
    mutationFn: (id: string) => request<void>(`environments/operations/${id}`, { method: "DELETE" }),
    onSuccess: () => refreshCatalog(cache),
    onError: (error) => void message.error(error.message),
  })
  const op = catalog.operation
  if (!op || op.id === dismissed) return null
  const busy = active(op)
  if (!busy && purpose && op.purpose !== purpose && catalog.selected[purpose] !== op.environment) return null
  if (op.state === "succeeded" && op.finishedAt && Date.now() - op.finishedAt > 60_000) return null
  const failed = op.state === "failed"
  return (
    <div className="env-notice" role="status">
      {busy && <Spin size="small" />}
      <div>
        <strong className={failed ? "negative" : op.state === "succeeded" ? "positive" : "context"}>{op.title}</strong>
        <div>
          {op.detail} {busy && ` · ${Math.floor(Math.max(0, Date.now() - op.startedAt) / 1000)} 秒`}
        </div>
      </div>
      <div className="env-tools">
        {busy ? (
          <Button
            size="small"
            loading={cancel.isPending || op.state === "cancelling"}
            onClick={() => cancel.mutate(op.id)}
          >
            取消操作
          </Button>
        ) : (
          <>
            {failed && catalog.entries.some((item) => item.id === op.environment) && (
              <Button size="small" onClick={() => openPython(op.environment)}>
                检查软件包
              </Button>
            )}
            <Button type="text" size="small" onClick={() => dismiss(op.id)}>
              关闭
            </Button>
          </>
        )}
      </div>
    </div>
  )
}

export function EnvironmentTools({ catalog, purpose }: { catalog: EnvironmentCatalog; purpose?: Purpose }) {
  const [dialog, setDialog] = useState<"register" | "create">()
  const close = () => setDialog(undefined)
  const selection = useSelection()
  const id = purpose ? catalog.selected[purpose] : null
  const entry = catalog.entries.find((item) => item.id === id)
  const busy = active(catalog.operation) || selection.isPending
  const props = {
    catalog,
    purpose,
    onClose: close,
    onAccept: (id: string) => {
      close()
      if (!purpose) openPython(id)
    },
  }
  return (
    <>
      <div className="env-tools">
        {purpose && (
          <Select
            className="env-select"
            aria-label={`${purposeNames[purpose]}解释器`}
            placeholder="选择已登记的 Python 环境"
            allowClear
            showSearch={{ optionFilterProp: "label" }}
            value={id ?? undefined}
            disabled={busy || !catalog.entries.length}
            options={catalog.entries.map((item) => ({
              value: item.id,
              label:
                item.name +
                " · Python " +
                item.python +
                " · " +
                kindNames[item.kind] +
                (item.available ? "" : " · 路径失效"),
              disabled: !item.available,
            }))}
            onChange={(id) => selection.mutate({ purpose, id: id ?? null })}
          />
        )}
        <Button
          icon={<Plus size={15} />}
          disabled={!catalog.canInstall || busy}
          type={!entry ? "primary" : "default"}
          onClick={() => setDialog("create")}
        >
          {purpose ? "新建推荐环境" : "新建环境"}
        </Button>
        <Button disabled={busy} icon={<FolderInput size={15} />} onClick={() => setDialog("register")}>
          添加已有解释器
        </Button>
      </div>
      {!catalog.canInstall && (
        <p className="caution">未找到 uv。可使用已有解释器，创建或修改环境需要安装 uv 或重新解压软件。</p>
      )}
      {selection.error && <Alert type="error" title={selection.error.message} />}
      {dialog === "create" && <CreateDialog {...props} />}
      {dialog === "register" && <RegisterDialog {...props} />}
    </>
  )
}

export function Assignment({
  purpose,
  catalog,
  missing,
}: {
  purpose: Purpose
  catalog: EnvironmentCatalog
  missing?: EnvironmentStatus["missing"]
}) {
  const [install, setInstall] = useState<{ extra?: TrainingExtra }>()
  const entry = catalog.entries.find((item) => item.id === catalog.selected[purpose])
  const disabled = !entry?.available || !catalog.canInstall || active(catalog.operation)
  return (
    <div className="env-binding">
      <EnvironmentTools catalog={catalog} purpose={purpose} />
      <p className="fine-print">
        {purpose === "reader"
          ? "用于读取电芯、建立分析索引、统计域分析和解析组件。"
          : purpose === "inference"
            ? "用于检查已导出的 ONNX 模型和在 CPU 上进行推理。"
            : "用于训练、迁移和权重评估。联邦模拟、特征投影和导出等功能的依赖可单独添加。"}
        同一个解释器可以关联多个功能。切换只更新关联。
      </p>
      {entry && (
        <div className="env-tools">
          <Button size="small" icon={<Boxes size={14} />} onClick={() => openPython(entry.id)}>
            管理软件包
          </Button>
          {entry.writable && (
            <Button size="small" disabled={disabled} icon={<PackagePlus size={14} />} onClick={() => setInstall({})}>
              安装推荐依赖
            </Button>
          )}
          {!entry.writable && <span className="context">只读解释器</span>}
        </div>
      )}
      <details className="env-spec" open={!entry}>
        <summary>推荐依赖 · Python 3.14</summary>
        <Requirements catalog={catalog} purpose={purpose} />
      </details>
      {purpose === "training" && (
        <details className="env-spec" open={!!missing}>
          <summary>按需添加的功能 {missing && "· 已检查软件包"}</summary>
          {trainingExtras.map((key) => {
            const specs = catalog.recommendations[key]
            const needed = missing?.[key]
            return (
              <div className="env-extra-info" key={key}>
                <span>{extraNames[key]}</span>
                <span className="context">
                  {needed ? (needed.length ? `缺少 ${needed.join("、")}` : "已安装") : specs.join("、")}
                </span>
                {entry?.writable && (!needed || needed.length > 0) && (
                  <Button
                    type="link"
                    size="small"
                    aria-label={`安装${extraNames[key]}依赖`}
                    disabled={disabled}
                    onClick={() => setInstall({ extra: key })}
                  >
                    安装
                  </Button>
                )}
              </div>
            )
          })}
        </details>
      )}
      {entry && install && (
        <PackageDialog
          key={entry.id}
          catalog={catalog}
          entry={entry}
          edit={{ action: "recommend", purpose, extra: install.extra }}
          onClose={() => setInstall(undefined)}
        />
      )}
      <OperationNotice catalog={catalog} purpose={purpose} />
    </div>
  )
}
