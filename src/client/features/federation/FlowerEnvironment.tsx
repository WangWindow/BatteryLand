import { useQueries } from "@tanstack/react-query"
import { App, Button } from "antd"
import { packageKey } from "../../../contracts/http/environments"
import { openPython, openSettings } from "../../workbench/settingsLocation"
import { active, packagesQuery, useCatalog, useChangePackages } from "../environments/queries"

export function useFlower(visible: boolean) {
  const environments = useCatalog(visible)
  const catalog = environments.data
  const entry = catalog?.entries.find((e) => e.id === catalog.selected.training)
  const queries: ReturnType<typeof packagesQuery>[] =
    visible && entry?.available && catalog ? [packagesQuery(entry, catalog)] : []
  const [packages] = useQueries({ queries })
  const spec = catalog?.recommendations.federation[0]
  const [name, version] = spec?.split("==") ?? []
  const installed = packages?.data?.find((p) => packageKey(p.name) === name)?.version
  const updating = active(catalog?.operation) && entry?.id === catalog?.operation?.environment
  const ready = !!entry?.available && !!version && installed === version && !updating
  return {
    catalog,
    entry,
    ready,
    installed,
    name,
    version,
    updating,
    error: environments.error ?? packages?.error,
    pending: environments.isPending || packages?.isPending,
  }
}

export function FlowerEnvironment({ status }: { status: ReturnType<typeof useFlower> }) {
  const { catalog, entry, ready, installed, name, version, updating, error, pending } = status
  const change = useChangePackages(entry?.id ?? "")
  const { modal, message } = App.useApp()
  const install = () => {
    if (!name || !version || !entry) return
    modal.confirm({
      title: `在 ${entry.name} 安装 Flower ${version}？`,
      content: (
        <>
          <p>
            将安装 {name}=={version} 及其依赖。{installed && `现有版本 ${installed} 将被替换。`}
          </p>
          <code>{entry.path}</code>
        </>
      ),
      okText: "安装",
      cancelText: "取消",
      onOk: () =>
        change.mutateAsync({ action: "install", name, version }).catch((err) => {
          message.error(err.message)
        }),
    })
  }
  const label = error
    ? error.message
    : updating
      ? "正在更新环境…"
      : pending
        ? "正在读取环境…"
        : !entry?.available
          ? "请选择可用的训练环境"
          : ready
            ? `Flower ${installed}`
            : installed
              ? `Flower ${installed} · 需要 ${version}`
              : `缺少 Flower ${version}`
  return (
    <div className="experiment-row simulation-environment">
      <span className="context">训练环境</span>
      <button type="button" className="link" onClick={() => openSettings("training")} title={entry?.path}>
        {entry?.name ?? "选择环境"}
      </button>
      <span className={ready || pending ? "context" : "caution"}>{label}</span>
      {!ready && !pending && !error && entry?.available && catalog?.canInstall && entry.writable && !!version && (
        <Button size="small" onClick={install} disabled={active(catalog.operation)} loading={change.isPending}>
          安装 Flower
        </Button>
      )}
      {entry && !ready && !pending && (
        <button type="button" className="link" onClick={() => openPython(entry.id)}>
          软件包管理
        </button>
      )}
    </div>
  )
}
