import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Empty, InputNumber, Modal, Select, Spin } from "antd"
import { Workflow } from "lucide-react"
import { useState } from "react"
import { transferSupport } from "../../../contracts/compute/components/catalog"
import { methodName } from "../../../contracts/compute/transfer"
import { partitionLabel } from "../../../contracts/http/datasets"
import { type Strategy, strategies, type WeightRef, weightLabel } from "../../../contracts/http/transfer"
import { dateTime } from "../../ui/format"
import { registryQuery } from "../components/queries"
import { partitionIssue, skippedHint, transferOptionIssue } from "../experiments/eligibility"
import { partitionsQuery } from "../experiments/queries"
import { transferYaml } from "../experiments/yaml"
import { sourcesQuery } from "./queries"
import "./transfer.css"

type Start = (version: string, split: string, name: string, yaml: string) => void

export function StartTransfer({ from, onStart, onBrowse }: { from?: string; onStart: Start; onBrowse: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button icon={<Workflow size={15} />} onClick={() => setOpen(true)}>
        {from ? "用此模型迁移" : "新建迁移实验"}
      </Button>
      {open && <SelectDomains from={from} onStart={onStart} onBrowse={onBrowse} onClose={() => setOpen(false)} />}
    </>
  )
}

function SelectDomains({
  from,
  onStart,
  onClose,
  onBrowse,
}: {
  from?: string
  onStart: Start
  onClose: () => void
  onBrowse: () => void
}) {
  const [id, setId] = useState(from)
  const [checkpoint, setCheckpoint] = useState<WeightRef["name"]>("checkpoint")
  const [split, setSplit] = useState("")
  const [choice, setMethod] = useState<Strategy>("full")
  const registry = useQuery(registryQuery)
  const [window, setWindow] = useState<number | null>()
  const sources = useQuery(sourcesQuery)
  const source = id ? sources.data?.find((s) => s.id === id) : sources.data?.[0]
  const support = source && transferSupport(source.config, registry.data)
  const method = support?.head ? choice : "full"
  const cutoff = window === undefined || !support?.shortWindow ? source?.config.early_cycles : window
  const valid = !!source && !!cutoff && Number.isInteger(cutoff) && cutoff > 0 && cutoff <= source.config.early_cycles
  const parts = useQuery({
    ...partitionsQuery({ source: source?.id, cutoff: valid ? cutoff : undefined }),
    enabled: valid,
  })
  const target = split
    ? parts.data?.find((p) => p.id === split)
    : (parts.data?.find((p) => !partitionIssue(p, "transfer")) ?? parts.data?.find((p) => !transferOptionIssue(p)))
  const issue = target && transferOptionIssue(target)
  const fullPoolIssue = target && partitionIssue(target, "transfer")
  const skipped = valid && target && !fullPoolIssue && skippedHint(target, cutoff)
  const weight = source?.weights.find((w) => w.name === checkpoint) ?? source?.weights[0]
  const error = sources.error ?? parts.error
  const create = () => {
    if (!valid || !source || !target || !weight || issue || error) return
    onClose()
    const name =
      `${source.imported ? source.name : partitionLabel(source)} → ${partitionLabel(target)} · ${methodName[method]}`.slice(
        0,
        80,
      )
    onStart(target.versionId, target.id, name, transferYaml(source, weight, target, name, method, cutoff))
  }
  return (
    <Modal
      open
      width={560}
      title="新建迁移实验"
      okText="配置迁移实验"
      cancelText="取消"
      onCancel={onClose}
      okButtonProps={{ disabled: !valid || !weight || !target || !!issue || !!error }}
      onOk={create}
    >
      {error ? (
        <Alert
          type="error"
          title={error.message}
          action={
            <Button
              onClick={() => {
                void sources.refetch()
                if (source) void parts.refetch()
              }}
            >
              重试
            </Button>
          }
        />
      ) : sources.isLoading ? (
        <Spin />
      ) : !source ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={id ? "找不到所选基线权重，请重新选择。" : "请先完成可用于迁移的基线训练"}
        />
      ) : (
        <div className="select-domains">
          <label htmlFor="transfer-source">源域与基线实验</label>
          <Select
            id="transfer-source"
            showSearch={{ optionFilterProp: "label" }}
            value={source.id}
            options={sources.data?.map((s) => ({
              value: s.id,
              label: `${s.name} · ${s.config.model} · ${dateTime(s.createdAt)}`,
            }))}
            onChange={(value) => {
              setId(value)
              setSplit("")
              setWindow(undefined)
              setCheckpoint("checkpoint")
            }}
          />
          <span className="context">
            {source.config.split_id ? partitionLabel(source) : "外部权重 · 请手动核对源域与目标域是否独立"} · 前{" "}
            {source.config.early_cycles} 条记录 × {source.config.points_per_cycle} 点
          </span>
          {source.weights.length > 1 ? (
            <>
              <label htmlFor="transfer-weights">源权重</label>
              <Select
                id="transfer-weights"
                value={weight?.name}
                onChange={setCheckpoint}
                options={source.weights.map((w) => ({
                  value: w.name,
                  label: weightLabel(w.epoch, !!source.imported?.federated),
                }))}
              />
            </>
          ) : (
            weight?.epoch != null && (
              <span className="context">{weightLabel(weight.epoch, !!source.imported?.federated)}</span>
            )
          )}
          <label htmlFor="transfer-method">微调方式</label>
          <Select
            id="transfer-method"
            value={method}
            onChange={setMethod}
            options={strategies
              .filter((value) => value === "full" || !!support?.head)
              .map((value) => ({
                value,
                label: methodName[value],
              }))}
          />
          <label htmlFor="transfer-window">目标域观察窗口</label>
          <div className="domain-selection">
            <InputNumber
              id="transfer-window"
              min={1}
              max={source.config.early_cycles}
              precision={0}
              value={cutoff}
              onChange={setWindow}
              disabled={!support?.shortWindow}
              suffix="圈"
            />
            {support?.shortWindow && <span className="context">可用范围 1–{source.config.early_cycles} 圈</span>}
          </div>
          <label htmlFor="transfer-target">目标域与数据划分</label>
          <Select
            id="transfer-target"
            loading={parts.isLoading}
            value={target?.id}
            onChange={setSplit}
            placeholder="请选择电芯独立的划分"
            showSearch={{ optionFilterProp: "label" }}
            options={parts.data?.map((p) => {
              const reason = partitionIssue(p, "transfer")
              return {
                value: p.id,
                disabled: !!transferOptionIssue(p),
                label: `${partitionLabel(p)} · ${reason ?? `训练 ${p.counts.train} / 验证 ${p.counts.validation} / 测试 ${p.counts.test}`}`,
              }
            })}
          />
          {target && !issue && fullPoolIssue && (
            <Alert
              type="warning"
              title={`使用全部训练电芯时，${fullPoolIssue}。下一步可设置样本量，系统会重新检查实际参与的电芯。`}
            />
          )}
          {skipped && <span className="context">{skipped}</span>}
          {parts.isSuccess && (!target || issue) ? (
            <Alert
              type="info"
              title={
                issue
                  ? `${issue}，请核对目标域划分。`
                  : "当前窗口下没有独立且含训练、验证和测试电芯的目标域。请调整窗口或数据划分。"
              }
              action={
                <Button
                  onClick={() => {
                    onClose()
                    onBrowse()
                  }}
                >
                  前往划分
                </Button>
              }
            />
          ) : (
            <span className="fine-print">下一步可编辑 YAML 或查看域分析。提交时只执行微调，完成后可按需运行对照。</span>
          )}
        </div>
      )}
    </Modal>
  )
}
