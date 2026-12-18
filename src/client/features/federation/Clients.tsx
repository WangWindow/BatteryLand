import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Input, InputNumber, Modal, Select, Spin } from "antd"
import { Network, Play, RefreshCw, X } from "lucide-react"
import { useId, useState } from "react"
import { clientCounts } from "../../../contracts/compute/federation"
import { type Devices, deviceWarning } from "../../../contracts/http/devices"
import { models, type Partition } from "../../../contracts/http/experiments"
import { request } from "../../api/http"
import { partitionIssue, windowLimit } from "../experiments/eligibility"
import { partitionsQuery } from "../experiments/queries"
import type { ClientSet, Room } from "./room"
import { StrategyFields } from "./StrategyFields"
import { useDemo } from "./useDemo"
import "./federation.css"

interface Props {
  selected?: string[]
  names?: string[]
  demo?: boolean
  onChange: (clients: ClientSet, room: Room) => void
  onRun?: (id: string) => void
  onBrowse: () => void
}

function reason(p: Partition) {
  return partitionIssue(p, "federation")
}
function label(p: Partition) {
  return `${p.dataset} D${p.version}/S${p.split} · ${p.splitName}`
}
function members(p: Partition) {
  const { train, validation, test } = p.counts
  return `训练 ${train} · 验证 ${validation} · 测试 ${test}`
}

export function Clients(props: Props) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button icon={props.demo ? <Play size={15} /> : <Network size={15} />} onClick={() => setOpen(true)}>
        {props.selected ? "调整客户端" : props.demo ? "双客户端演示" : "新建联邦模拟"}
      </Button>
      {open && <ClientDialog {...props} onClose={() => setOpen(false)} />}
    </>
  )
}

function ClientDialog({ selected, names, demo, onChange, onRun, onBrowse, onClose }: Props & { onClose: () => void }) {
  const id = useId()
  const [ids, setIds] = useState(selected ?? [])
  const [aliases, rename] = useState<Record<string, string>>(() =>
    Object.fromEntries((selected ?? []).map((id, i) => [id, names?.[i] ?? ""])),
  )
  const [room, change] = useState<Room>({
    name: demo ? "双客户端演示" : "",
    model: models[0],
    strategy: "FedAvg",
    parameters: {},
    rounds: demo ? 2 : 5,
    local: 1,
  })
  const update = (values: Partial<Room>) => change((s) => ({ ...s, ...values }))
  const demoRun = useDemo({ onRun, onClose })
  const devices = useQuery({
    queryKey: ["devices"],
    enabled: !!demo,
    queryFn: ({ signal }) => request<Devices>("devices", { signal }),
    staleTime: 5000,
  })
  const warning = demo && (devices.error?.message || deviceWarning("auto", devices.data))
  const parts = useQuery(partitionsQuery({ clients: ids }))
  const all = parts.data ?? []
  const assignments = ids.map((id) => all.find((p) => p.id === id))
  const valid = assignments.filter((p): p is Partition => !!p && !reason(p))
  const options = all.filter((p) => !ids.includes(p.id))
  const aliasesInOrder = ids.map((id, i) => aliases[id]?.trim() || `C${i + 1}`)
  const duplicate = aliasesInOrder.length !== new Set(aliasesInOrder).size
  const ready = valid.length === ids.length && valid.length >= 2 && !duplicate && parts.isSuccess && !parts.isFetching
  const limit = demo ? 2 : 8
  const total = clientCounts(valid)
  const add = (id: string) => {
    if (id && !ids.includes(id) && ids.length < limit) setIds([...ids, id])
  }
  const apply = (launch = false) => {
    if (!ready || !valid[0]) return
    const clients = { primary: valid[0], additional: ids.slice(1), names: aliasesInOrder, parts: valid }
    if (launch) return demoRun.confirm(clients, room)
    onChange(clients, room)
    onClose()
  }
  const busy = demoRun.busy
  return (
    <Modal
      open
      width={775}
      title={selected ? "调整联邦客户端" : demo ? "双客户端演示" : "新建联邦模拟"}
      onCancel={onClose}
      closable={!busy}
      keyboard={!busy}
      mask={{ closable: !busy }}
      footer={
        <div className="experiment-row">
          <Button
            type="link"
            disabled={busy}
            onClick={() => {
              onClose()
              onBrowse()
            }}
          >
            管理数据划分
          </Button>
          <span className="spacer" />
          <Button disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button type={demo ? "default" : "primary"} disabled={!ready || busy} onClick={() => apply()}>
            {selected ? "应用划分" : "配置联邦实验"}
          </Button>
          {demo && (
            <Button
              type="primary"
              loading={busy}
              disabled={!ready || !!warning || devices.isPending}
              onClick={() => apply(true)}
            >
              启动演示
            </Button>
          )}
        </div>
      }
    >
      <p className="fine-print">
        每个客户端选择一份有训练电池的划分，验证和测试组可选。客户端之间不能共用参与电池。可在同一数据集中排除不同的电池，分别保存划分。
      </p>
      {!selected && (
        <div className="room-fields">
          <label htmlFor={`${id}-name`}>
            实验名
            <Input
              id={`${id}-name`}
              maxLength={80}
              placeholder="根据首个客户端自动生成"
              value={room.name}
              onChange={(e) => update({ name: e.target.value })}
            />
          </label>
          <label htmlFor={`${id}-model`}>
            模型
            <Select
              id={`${id}-model`}
              value={room.model}
              aria-label="联邦模型"
              options={models.map((value) => ({ value }))}
              onChange={(model) => update({ model })}
            />
          </label>
          <label htmlFor={`${id}-rounds`}>
            聚合轮数
            <InputNumber
              id={`${id}-rounds`}
              min={1}
              max={500}
              precision={0}
              value={room.rounds}
              onChange={(rounds) => rounds && update({ rounds })}
            />
          </label>
          <label htmlFor={`${id}-local`}>
            本地轮数
            <InputNumber
              id={`${id}-local`}
              min={1}
              max={20}
              precision={0}
              value={room.local}
              onChange={(local) => local && update({ local })}
            />
          </label>
        </div>
      )}
      {!selected && <StrategyFields room={room} update={update} />}
      {parts.error && <Alert type="error" title={parts.error.message} />}
      <div className="experiment-row">
        <strong>
          已加入 {ids.length} / {limit}
        </strong>
        <span className="context">{ids.length < 2 ? `还需要 ${2 - ids.length} 个客户端` : "按训练电池数量加权"}</span>
        <span className="spacer" />
        {parts.isFetching && <Spin size="small" />}
        <Button type="text" icon={<RefreshCw size={14} />} onClick={() => void parts.refetch()}>
          刷新划分
        </Button>
      </div>
      <ol className="client-list">
        {ids.map((id, i) => {
          const part = assignments[i]
          const issue = part ? reason(part) : parts.isLoading ? undefined : "找不到划分"
          const code = `C${i + 1}`
          return (
            <li key={id}>
              <strong>{code}</strong>
              <Input
                aria-label={`${code} 客户端名称`}
                maxLength={48}
                value={aliases[id] ?? ""}
                placeholder="客户端名称"
                onChange={(e) => rename({ ...aliases, [id]: e.target.value })}
              />
              <div>
                <div className="truncate" title={part && label(part)}>
                  {part ? label(part) : parts.isLoading ? "核对划分中…" : "划分不可用"}
                </div>
                <span className={issue ? "caution" : "context"}>{issue ?? (part && members(part))}</span>
              </div>
              <span>{part && !issue ? `${((100 * part.counts.train) / total.train).toFixed(1)}%` : "—"}</span>
              <Button
                size="small"
                type="text"
                icon={<X size={14} />}
                aria-label={`移除客户端 ${code}`}
                onClick={() => setIds(ids.filter((value) => value !== id))}
              />
            </li>
          )
        })}
      </ol>
      {duplicate && <p className="caution">请为每个客户端指定不同名称。</p>}
      {ids.length < limit && (
        <Select
          className="join-client"
          style={{ width: "100%" }}
          aria-label="添加客户端划分"
          value={null}
          placeholder="选择一份数据划分加入客户端"
          loading={parts.isLoading}
          showSearch={{ optionFilterProp: "label" }}
          onChange={add}
          notFoundContent="没有更多已保存划分"
          options={options.map((p) => ({
            value: p.id,
            disabled: !!reason(p),
            label: `${label(p)} · ${reason(p) ?? members(p)}`,
          }))}
        />
      )}
      {ready && (
        <p>
          共训练 {total.train} 块 · 验证 {total.validation} 块 · 测试 {total.test} 块 · 共同观察窗口上限{" "}
          {Math.min(...valid.map(windowLimit))} 条
        </p>
      )}
      <p className="fine-print">
        Flower 在本机依次训练各客户端，共享训练标签缩放参数。实验使用调度器分配的 NVIDIA GPU，未启用安全聚合或差分隐私。
      </p>
      {warning && <Alert type="warning" title={warning} />}
      {demoRun.failed && <Alert type="warning" title={`实验已保存，可在实验列表继续配置 · ${demoRun.failed.name}`} />}
    </Modal>
  )
}
