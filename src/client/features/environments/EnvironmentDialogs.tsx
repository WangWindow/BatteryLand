import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Checkbox, Input, Modal, Select, Spin } from "antd"
import { RefreshCw } from "lucide-react"
import { useState } from "react"
import { driverSummary } from "../../../contracts/http/devices"
import {
  type CreateEnvironment,
  type CudaBuild,
  cudaBuilds,
  cudaName,
  type EnvironmentCatalog,
  type EnvironmentOperation,
  extraNames,
  type Purpose,
  type PythonCandidate,
  purposeNames,
  purposes,
  pythonVersions,
  type TrainingExtra,
  trainingExtras,
} from "../../../contracts/http/environments"
import { environmentQuery } from "../../api/environment"
import { request } from "../../api/http"
import { post, refreshCatalog } from "./queries"

interface DialogProps {
  catalog: EnvironmentCatalog
  purpose?: Purpose
  onClose: () => void
  onAccept: (id: string) => void
}

export interface TorchOptions {
  cuda?: CudaBuild
  torch?: string
}

export function TorchFields({
  options,
  update,
  existing,
}: {
  options: TorchOptions
  update: (value: TorchOptions) => void
  existing?: string
}) {
  const { data } = useQuery(environmentQuery("training"))
  const devices = data && "gpus" in data ? data : undefined
  return (
    <>
      <label htmlFor="torch-build">PyTorch 构建</label>
      {devices &&
        (devices.gpus.length ? (
          <span className="context">
            {[...new Set(devices.gpus.map((gpu) => gpu.name)), driverSummary(devices)].filter(Boolean).join(" · ")}
          </span>
        ) : (
          <span className="caution">未检测到可用的 NVIDIA 显卡。安装后仍需显卡和驱动才能运行 PyTorch。</span>
        ))}
      <Select
        id="torch-build"
        value={options.cuda ?? (existing ? "keep" : undefined)}
        placeholder="根据目标电脑的 NVIDIA 驱动选择 CUDA"
        options={[
          ...(existing ? [{ value: "keep", label: `保留已安装的 PyTorch ${existing}` }] : []),
          ...cudaBuilds.map((key) => ({ value: key, label: `${cudaName(key)} · ${key}` })),
        ]}
        onChange={(value) => update(value === "keep" ? {} : { ...options, cuda: value as CudaBuild })}
      />
      {options.cuda && (
        <>
          <label htmlFor="torch-release">PyTorch 版本（可选）</label>
          <Input
            id="torch-release"
            placeholder="留空时解析兼容版本，例如指定 2.11.0"
            value={options.torch ?? ""}
            onChange={(e) => update({ ...options, torch: e.target.value.trim() || undefined })}
          />
        </>
      )}
      <p className="fine-print">
        {options.cuda && existing && "这会替换现有 PyTorch。"}
        CUDA 构建可能需要下载数 GB。请按目标电脑选择，安装后在“模型训练”检查环境。
      </p>
    </>
  )
}

export function Requirements({ catalog, purpose }: { catalog: EnvironmentCatalog; purpose: Purpose }) {
  return (
    <div className="env-requirements">
      {catalog.recommendations[purpose].map((spec) => (
        <code key={spec}>{spec}</code>
      ))}
    </div>
  )
}

export function ExtraPackages({
  catalog,
  selected,
  onChange,
}: {
  catalog: EnvironmentCatalog
  selected: TrainingExtra[]
  onChange: (items: TrainingExtra[]) => void
}) {
  return (
    <fieldset className="env-extras">
      <legend>按需添加功能</legend>
      {trainingExtras.map((key) => (
        <Checkbox
          key={key}
          checked={selected.includes(key)}
          onChange={({ target }) => onChange(target.checked ? [...selected, key] : selected.filter((k) => k !== key))}
        >
          {extraNames[key]} <small className="context">{catalog.recommendations[key].join("、")}</small>
        </Checkbox>
      ))}
    </fieldset>
  )
}

export function CreateDialog({ catalog, purpose, onClose, onAccept }: DialogProps) {
  const cache = useQueryClient()
  const [name, setName] = useState(purpose ? purposeNames[purpose] : "")
  const [profile, setProfile] = useState<Purpose | "empty">(purpose ?? "empty")
  const [python, setPython] = useState<CreateEnvironment["python"]>("3.14")
  const [torch, setTorch] = useState<TorchOptions>({})
  const [extras, setExtras] = useState<TrainingExtra[]>([])
  const create = useMutation({
    mutationFn: (input: CreateEnvironment) => post<EnvironmentOperation>("", input),
    onSuccess: async (op) => {
      await refreshCatalog(cache)
      onAccept(op.environment)
    },
  })
  const duplicate = catalog.entries.some((entry) => entry.name.toLowerCase() === name.trim().toLowerCase())
  const options =
    profile === "empty" ? {} : { purpose: profile, ...(profile === "training" ? { ...torch, extras } : {}) }
  return (
    <Modal
      open
      title={purpose ? "新建推荐环境" : "新建 Python 环境"}
      className="env-dialog"
      centered
      onCancel={onClose}
      okText={profile === "empty" ? "创建空白环境" : "创建并安装"}
      confirmLoading={create.isPending}
      okButtonProps={{ disabled: !name.trim() || duplicate || (profile === "training" && !torch.cuda) }}
      onOk={() => create.mutate({ name: name.trim(), python, ...options })}
    >
      <div className="env-form">
        <label htmlFor="create-python-name">环境名称</label>
        <Input
          id="create-python-name"
          autoFocus
          value={name}
          maxLength={64}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如，寿命预测"
        />
        {duplicate && <span className="negative">该名称已被使用，请更换名称。</span>}
        <label htmlFor="create-python-version">Python 版本</label>
        <Select
          id="create-python-version"
          value={python}
          onChange={setPython}
          options={pythonVersions.map((v, i) => ({ value: v, label: `Python ${v}${i === 0 ? " · 推荐" : ""}` }))}
        />
        <p className="fine-print">
          优先使用已有的兼容 Python，缺少时由 uv 下载。新环境位于计算目录，各环境的包彼此独立。
        </p>
        {!purpose && (
          <>
            <label htmlFor="create-recipe">安装内容</label>
            <Select
              id="create-recipe"
              value={profile}
              onChange={setProfile}
              options={[
                { value: "empty", label: "空白环境 · 自行安装软件包" },
                ...purposes.map((p) => ({ value: p, label: `${purposeNames[p]} · 推荐依赖` })),
              ]}
            />
          </>
        )}
        {profile !== "empty" && (
          <>
            <span>推荐依赖</span>
            <Requirements catalog={catalog} purpose={profile} />
            {profile === "training" && (
              <>
                <TorchFields options={torch} update={setTorch} />
                <ExtraPackages catalog={catalog} selected={extras} onChange={setExtras} />
              </>
            )}
            <p>
              安装成功后会将“{purposeNames[profile]}”关联到新环境。{catalog.selected[profile] && "原环境仍会保留。"}
            </p>
          </>
        )}
        {create.error && <Alert type="error" title={create.error.message} />}
      </div>
    </Modal>
  )
}

export function RegisterDialog({ catalog, purpose, onClose, onAccept }: DialogProps) {
  const cache = useQueryClient()
  const { message } = App.useApp()
  const [name, setName] = useState("")
  const [path, setPath] = useState("")
  const sources = useQuery({
    queryKey: ["python", "discover"],
    queryFn: ({ signal }) => request<PythonCandidate[]>("environments/discover", { signal }),
    staleTime: 0,
  })
  const register = useMutation({
    mutationFn: () => post<{ id: string }>("/register", { path: path.trim(), name: name.trim() }),
    onSuccess: async ({ id }) => {
      if (purpose)
        try {
          await post("/selection", { id, purpose }, "PUT")
        } catch (error) {
          void message.warning(`登记成功，尚未切换。${(error as Error).message}`)
        }
      await refreshCatalog(cache)
      void cache.invalidateQueries({ queryKey: ["python", "discover"] })
      onAccept(id)
    },
  })
  const duplicate = catalog.entries.some((entry) => entry.name.toLowerCase() === name.trim().toLowerCase())
  const pick = (item: PythonCandidate) => {
    setPath(item.path)
    const parts = item.path.split(/[/\\]/)
    const folder = /^(scripts|bin)$/i.test(parts.at(-2) ?? "") ? parts.at(-3) : parts.at(-2)
    setName((folder && folder !== "usr" ? folder : (parts.at(-1) ?? "")).slice(0, 64))
  }
  return (
    <Modal
      open
      title="添加已有解释器"
      className="env-dialog"
      centered
      onCancel={onClose}
      width={620}
      okText={purpose ? `信任并用于${purposeNames[purpose]}` : "信任并登记"}
      confirmLoading={register.isPending}
      okButtonProps={{ disabled: !name.trim() || !path.trim() || duplicate }}
      onOk={() => register.mutate()}
    >
      <div className="env-form">
        <div className="env-tools">
          <strong>发现的解释器</strong>
          <Button
            type="text"
            size="small"
            icon={<RefreshCw size={14} />}
            loading={sources.isFetching}
            onClick={() => void sources.refetch()}
          >
            重新扫描
          </Button>
        </div>
        {sources.isLoading ? (
          <Spin size="small" />
        ) : sources.error ? (
          <p className="negative">{sources.error.message}</p>
        ) : sources.data?.length ? (
          <div className="env-candidates">
            {sources.data.map((item) => (
              <button type="button" key={item.path} aria-pressed={path === item.path} onClick={() => pick(item)}>
                <strong>{item.source}</strong>
                <code>{item.path}</code>
              </button>
            ))}
          </div>
        ) : (
          <span className="context">未发现其他解释器，可直接填写路径。</span>
        )}
        <label htmlFor="external-python">解释器或环境目录的绝对路径</label>
        <Input
          id="external-python"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          allowClear
          placeholder={
            catalog.windows ? "D:\\envs\\battery\\Scripts\\python.exe" : "/home/user/envs/battery/bin/python"
          }
        />
        <label htmlFor="import-python-name">环境名称</label>
        <Input id="import-python-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={64} />
        {duplicate && <span className="negative">该名称已被使用，请更换名称。</span>}
        <p className="fine-print">
          请填写运行 BatteryLand 的电脑上的路径。支持 64 位 CPython 3.12 至 3.14，系统 Python 和 Conda 基础环境只读。
        </p>
        <Alert type="warning" showIcon title="登记会运行这个 Python 解释器。请仅选择你信任的环境。" />
        {register.error && <Alert type="error" title={register.error.message} />}
      </div>
    </Modal>
  )
}
