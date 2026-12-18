import { useQuery } from "@tanstack/react-query"
import { Alert, Checkbox, Input, Modal, Select, Spin } from "antd"
import { useState } from "react"
import {
  type ChangePackages,
  type EnvironmentCatalog,
  type Purpose,
  type PythonEntry,
  type PythonPackage,
  packageKey,
  purposeNames,
  purposes,
  recommended,
  type TrainingExtra,
} from "../../../contracts/http/environments"
import { ExtraPackages, TorchFields, type TorchOptions } from "./EnvironmentDialogs"
import { packagesQuery, roles, useChangePackages } from "./queries"

export type Edit =
  | { action: "recommend"; purpose?: Purpose; extra?: TrainingExtra }
  | { action: "install" }
  | { action: "upgrade" | "uninstall"; pkg: PythonPackage }

interface Props {
  catalog: EnvironmentCatalog
  entry: PythonEntry
  edit: Edit
  onClose: () => void
}

const actionNames = { recommend: "安装推荐依赖", install: "安装软件包", upgrade: "更新软件包", uninstall: "卸载软件包" }

function Compare({ current, specs, align }: { current: Map<string, string>; specs: string[]; align: boolean }) {
  return (
    <div className="env-plan">
      <strong>软件包</strong>
      <strong>当前版本</strong>
      <strong>操作</strong>
      {specs
        .filter((spec) => !spec.startsWith("torch>="))
        .map((spec) => {
          const [name, version] = spec.split("==")
          if (!name || !version) return null
          const installed = current.get(packageKey(name))
          return (
            <div className="env-plan-row" key={spec}>
              <code>{name}</code>
              <span>{installed ?? "未安装"}</span>
              <span className={!installed || (align && installed !== version) ? "env-change" : "context"}>
                {!installed
                  ? `安装 ${version}`
                  : installed === version
                    ? "保留"
                    : align
                      ? `调整至 ${version}`
                      : `保留 · 推荐 ${version}`}
              </span>
            </div>
          )
        })}
    </div>
  )
}

export function PackageDialog({ catalog, entry, edit, onClose }: Props) {
  const { data, error } = useQuery(packagesQuery(entry, catalog))
  const change = useChangePackages(entry.id)
  const [name, setName] = useState("pkg" in edit ? edit.pkg.name : "")
  const [version, setVersion] = useState("")
  const [recipe, setRecipe] = useState<Purpose>(
    (edit.action === "recommend" && edit.purpose) || roles(catalog, entry.id)[0] || "reader",
  )
  const [align, setAlign] = useState(false)
  const [options, setOptions] = useState<TorchOptions>({})
  const [extras, setExtras] = useState<TrainingExtra[]>(edit.action === "recommend" && edit.extra ? [edit.extra] : [])
  const current = new Map(data?.map((item) => [packageKey(item.name), item.version]))
  const key = packageKey(name.trim())
  const other = roles(catalog, entry.id).map((role) => purposeNames[role])
  const recommend = edit.action === "recommend"
  const uninstall = edit.action === "uninstall"
  const torch = !uninstall && (recommend ? recipe === "training" : key === "torch")
  const existing = current.get("torch")
  const cpu = existing?.includes("+cpu")
  const canKeep = recommend && !!existing && !cpu
  const specs = recommended(catalog.recommendations, recipe, extras)
  const unchanged =
    recommend &&
    data &&
    specs.every((spec) => {
      if (spec.startsWith("torch>=")) return canKeep && !options.cuda
      const [pkg, pinned] = spec.split("==")
      const candidate = pkg && current.get(packageKey(pkg))
      return candidate && (!align || candidate === pinned)
    })
  const submit = () => {
    let input: ChangePackages
    if (recommend) input = { action: "recommend", purpose: recipe, align, ...(torch ? { ...options, extras } : {}) }
    else if (uninstall) input = { action: "uninstall", name: key }
    else
      input = {
        action: edit.action,
        name: key,
        ...(torch ? { cuda: options.cuda, version: options.torch } : { version: version.trim() || undefined }),
      }
    change.mutate(input, { onSuccess: onClose })
  }
  const validName = /^[a-zA-Z0-9]+(?:[-_.]+[a-zA-Z0-9]+)*$/.test(name.trim())
  const ready = !!data && !error && !unchanged && (recommend || validName) && (!torch || options.cuda || canKeep)
  return (
    <Modal
      open
      title={`${actionNames[edit.action]} · ${entry.name}`}
      className="env-dialog"
      centered
      width={580}
      okText={uninstall ? "确认卸载" : recommend ? "确认安装" : actionNames[edit.action]}
      okButtonProps={{ disabled: !ready, danger: uninstall }}
      confirmLoading={change.isPending}
      onOk={submit}
      onCancel={onClose}
    >
      <div className="env-form">
        {entry.kind !== "managed" && (
          <Alert type="warning" showIcon title="将修改已有环境，其他使用它的程序也会受影响。" />
        )}
        <code className="context env-target" title={entry.path}>
          {entry.path}
        </code>
        {other.length > 0 && <span>使用此环境的功能包括 {other.join("、")}。</span>}
        {!data && !error && <Spin size="small" />}
        {error && <Alert type="error" title={error.message} />}
        {recommend ? (
          <>
            <label htmlFor="install-profile">推荐环境</label>
            <Select
              id="install-profile"
              value={recipe}
              onChange={setRecipe}
              options={purposes.map((p) => ({ value: p, label: purposeNames[p] }))}
            />
            {recipe === "training" && <ExtraPackages catalog={catalog} selected={extras} onChange={setExtras} />}
            {data && <Compare current={current} specs={specs} align={align} />}
            <Checkbox checked={align} onChange={(e) => setAlign(e.target.checked)}>
              将上表中版本不同的包调整至推荐版本
            </Checkbox>
          </>
        ) : uninstall ? (
          <Alert
            type="warning"
            title={`将卸载 ${name} ${current.get(key)}`}
            description="依赖它的功能可能会停止工作，其他依赖包会保留。"
          />
        ) : (
          <>
            <label htmlFor="package-name">软件包名</label>
            <Input
              autoFocus
              id="package-name"
              maxLength={128}
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={edit.action === "upgrade"}
              placeholder="例如 numpy"
            />
            {name && !validName && <span className="negative">请只填写包名，版本号单独填写。</span>}
            {current.has(key) && <span className="context">已安装 {current.get(key)}</span>}
            {!torch && (
              <>
                <label htmlFor="package-version">版本（可选）</label>
                <Input
                  id="package-version"
                  value={version}
                  onChange={(e) => setVersion(e.target.value)}
                  maxLength={64}
                  placeholder={edit.action === "upgrade" ? "留空更新到最新兼容版本" : "留空由 uv 解析兼容版本"}
                />
              </>
            )}
          </>
        )}
        {torch && cpu && (
          <span className="caution">已安装 CPU 版 PyTorch。请明确选择 CUDA 构建以替换它，或使用其他环境。</span>
        )}
        {torch && <TorchFields options={options} update={setOptions} existing={canKeep ? existing : undefined} />}
        {unchanged && <span className="positive">所选依赖都已安装，当前无需更改。</span>}
        {!uninstall && (
          <p className="fine-print">仅安装二进制发行包，依赖解析可能调整关联包。请核对包名和来源后继续。</p>
        )}
        {change.error && <Alert type="error" title={change.error.message} />}
      </div>
    </Modal>
  )
}
