import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Input, Modal, Spin } from "antd"
import { PencilLine, Square, Trash2 } from "lucide-react"
import { useContext, useId, useState } from "react"
import { weightTemplate } from "../../../contracts/compute/components/templates"
import type { SourceModel } from "../../../contracts/http/transfer"
import { needsScale, sourceLabel, type WeightMetadata, type WeightReferences } from "../../../contracts/http/weights"
import { request } from "../../api/http"
import { DownloadFile } from "../../ui/DownloadFile"
import { dateTime, size } from "../../ui/format"
import { OpenReference } from "../../ui/ResourceActions"
import { StartTransfer } from "../transfer/StartTransfer"
import { Evaluation, type EvaluationActions } from "./Evaluation"
import { LabelScale } from "./LabelScale"
import { modelStates, refreshWeights, weightKey } from "./queries"

interface Props extends EvaluationActions {
  run: SourceModel
  meta: WeightMetadata
  onRun: (id: string) => void
  onSelect: (id: string) => void
}

function Edit({ run, meta, close }: { run: SourceModel; meta: WeightMetadata; close: () => void }) {
  const id = useId()
  const [name, setName] = useState(run.name)
  const [note, setNote] = useState(meta.note)
  const client = useQueryClient()
  const save = useMutation({
    mutationFn: () =>
      request<void>(`weights/${run.id}`, {
        method: "PATCH",
        body: JSON.stringify({ key: meta.key, name: name.trim(), note }),
      }),
    onSuccess: async () => {
      await refreshWeights(client)
      close()
    },
  })
  return (
    <Modal
      open
      title="编辑权重信息"
      onCancel={close}
      okText="保存"
      cancelText="取消"
      onOk={() => save.mutate()}
      confirmLoading={save.isPending}
      okButtonProps={{ disabled: !name.trim() }}
    >
      <p>
        <label htmlFor={`${id}-name`}>
          名称
          <Input id={`${id}-name`} autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
      </p>
      <label htmlFor={`${id}-note`}>
        说明
        <Input.TextArea
          id={`${id}-note`}
          maxLength={2000}
          autoSize={{ minRows: 3, maxRows: 8 }}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      {save.error && <Alert type="error" title={save.error.message} />}
    </Modal>
  )
}

export function RegisteredWeight({ run, meta, onRun, onSelect, ...actions }: Props) {
  const client = useQueryClient()
  const open = useContext(OpenReference)
  const [edit, setEdit] = useState(false)
  const { modal, message } = App.useApp()
  const path = `weights/${run.id}`
  const pending = meta.state === "queued" || meta.state === "preparing"
  const weight = run.weights[0]
  const { origin } = meta
  const { config } = run
  const refs = useQuery({
    queryKey: ["weights", run.id, "usage"],
    queryFn: ({ signal }) => request<WeightReferences>(`${path}/usage`, { signal }),
    enabled: !pending && actions.visible,
    staleTime: 0,
  })
  const usage = refs.data
  const referenced = !!(usage?.runs.length || usage?.experiments.length)
  const stop = useMutation({
    mutationFn: () => request(`${path}/cancel`, { method: "POST" }),
    onSuccess: () => refreshWeights(client),
  })
  const remove = () =>
    usage &&
    modal.confirm({
      title: `删除权重「${run.name}」？`,
      content: "删除上传的原始文件、计算副本与登记信息。此操作无法撤销。",
      okText: "删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: async () => {
        try {
          const result = await request<{ cleaned: boolean }>(path, {
            method: "DELETE",
            body: JSON.stringify({ key: usage.key }),
          })
          if (result.cleaned) message.success("已删除权重")
          else message.warning("登记信息已删除，文件将在服务重启时重试清理。")
          await refreshWeights(client)
          onSelect(weightKey(""))
        } catch (error) {
          message.error(error instanceof Error ? error.message : "删除失败")
          void refs.refetch()
        }
      },
    })
  return (
    <article className="model-detail">
      <div className="model-line">
        <h2>
          {sourceLabel(run)} · {run.name}
        </h2>
        <span className="context">{modelStates[meta.state]}</span>
        <span className="spacer" />
        {pending ? (
          <Button icon={<Square size={14} />} loading={stop.isPending} onClick={() => stop.mutate()}>
            停止检查
          </Button>
        ) : (
          <>
            <Button icon={<PencilLine size={14} />} onClick={() => setEdit(true)}>
              编辑信息
            </Button>
            <Button icon={<Trash2 size={14} />} danger disabled={!usage || referenced || !!refs.error} onClick={remove}>
              删除权重
            </Button>
          </>
        )}
        {weight && <StartTransfer from={run.id} onStart={actions.onExperiment} onBrowse={actions.onBrowse} />}
      </div>
      {edit && <Edit run={run} meta={meta} close={() => setEdit(false)} />}
      <div className="model-line context">
        {meta.file} · {size(meta.bytes)} · {dateTime(meta.createdAt)}
        <DownloadFile path={`${path}/file`} label="下载原文件" name={meta.file} />
      </div>
      {pending ? (
        <p role="status">
          <Spin size="small" /> {meta.message}
        </p>
      ) : !weight ? (
        <Alert type={meta.state === "failed" ? "error" : "info"} showIcon title={meta.message} />
      ) : (
        <p className="context">{meta.message}</p>
      )}
      {stop.error && <Alert type="error" title={stop.error.message} />}
      <dl className="metadata">
        <dt>来源</dt>
        <dd>
          {origin ? (
            <button type="button" className="link" onClick={() => onRun(origin)}>
              R{meta.runNumber} · {run.dataset} D{run.version} / S{run.split}
            </button>
          ) : (
            "外部上传 · 未登记训练数据，需自行确认样本独立性"
          )}
        </dd>
        <dt>网络</dt>
        <dd>
          {config.model} · 隐藏 {config.width} · 前馈 {config.inner_width} · 圈内 {config.cycle_layers} 层 · 跨圈{" "}
          {config.sequence_layers} 层 · Dropout {config.dropout}
          {config.model === "CPTransformer" && ` · ${config.attention_heads} 头`}
        </dd>
        <dt>输入</dt>
        <dd>
          浮点 [批次, {config.early_cycles}, 3, {config.points_per_cycle}] · 电压、倍率、相对容量
        </dd>
        <dt>标签缩放</dt>
        <dd>{needsScale(run) ? "仅微调 · 训练时由目标训练组估计" : <LabelScale run={run} />}</dd>
        <dt>原文件 SHA-256</dt>
        <dd>
          <code>{meta.digest}</code>
        </dd>
        {weight && (
          <>
            <dt>计算副本 SHA-256</dt>
            <dd>
              <code>{weight.digest}</code>
            </dd>
          </>
        )}
        {meta.note && (
          <>
            <dt>说明</dt>
            <dd style={{ whiteSpace: "pre-wrap" }}>{meta.note}</dd>
          </>
        )}
        {!pending && (
          <>
            <dt>使用情况</dt>
            <dd>
              {refs.error ? (
                <Button onClick={() => void refs.refetch()}>引用读取失败，重新加载</Button>
              ) : !usage ? (
                <Spin size="small" />
              ) : !referenced ? (
                "暂无引用"
              ) : (
                <>
                  <span className="context">请先解除下列引用再删除</span>
                  {usage.experiments.map((e) => (
                    <div key={e.id}>
                      <button className="link" type="button" onClick={() => open({ kind: "experiment", ...e })}>
                        实验 · {e.name}
                      </button>
                    </div>
                  ))}
                  {usage.runs.map((r) => (
                    <div key={r.id}>
                      <button className="link" type="button" onClick={() => onRun(r.id)}>
                        R{r.number} · {r.name}
                      </button>
                    </div>
                  ))}
                </>
              )}
            </dd>
          </>
        )}
      </dl>
      {weight &&
        (needsScale(run) ? (
          <Alert type="info" title="未提供寿命标签缩放信息。可新建微调，直接评估不可用。" />
        ) : (
          <Evaluation
            {...actions}
            origin={{ weights: run.id }}
            preferred={config.split_id}
            external={!meta.origin}
            name={`${sourceLabel(run)} · ${run.name}`}
            cycles={config.early_cycles}
            points={config.points_per_cycle}
            template={(p, role, title) => weightTemplate(p, run, weight, role, title)}
          />
        ))}
    </article>
  )
}
