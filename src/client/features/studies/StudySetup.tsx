import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Input, Progress, Segmented, Spin } from "antd"
import { Play, RefreshCw } from "lucide-react"
import { useEffect, useState } from "react"
import type { StudySpec } from "../../../contracts/http/studies"
import { useEnvironmentNotice } from "../../ui/EnvironmentNotice"
import { count, size } from "../../ui/format"
import { Groups, Network, Parameters } from "./Inputs"
import { planQuery, studyOptions, submit } from "./queries"

export const defaults: StudySpec = {
  space: "physical",
  sources: [],
  targets: [],
  stride: 1,
  limit: 200,
  coverage: 0.5,
  seed: 42,
  level: "cycle",
  points: 3000,
  pool: 64,
  pca: 50,
  fit: "all",
  method: "pca",
  perplexity: 30,
}
export interface Draft {
  name: string
  spec: StudySpec
}
interface Props {
  draft: Draft
  onEdit: (draft: Draft) => void
  onOpen: (id: string) => void
  onWeights: () => void
  onDatasets: () => void
}
export function StudySetup({ draft, onEdit, onOpen, onWeights, onDatasets }: Props) {
  const { spec, name } = draft
  const { message, modal } = App.useApp()
  const client = useQueryClient()
  const groups = useQuery(studyOptions)
  const model = spec.space === "model"
  const reader = useEnvironmentNotice("reader")
  const training = useEnvironmentNotice("training", undefined, model, "projection")
  const [delayed, setDelayed] = useState(spec)
  useEffect(() => {
    const timer = setTimeout(() => setDelayed(spec), 260)
    return () => clearTimeout(timer)
  }, [spec])
  const valid = !!spec.sources.length && !!spec.targets.length && (!model || !!spec.random || !!spec.weights)
  const plan = useQuery(planQuery(delayed, valid && spec === delayed))
  const data = valid && spec === delayed ? plan.data : undefined
  const save = useMutation({
    mutationFn: submit,
    onSuccess: (job) => {
      client.setQueryData(["studies", "details", job.id], job)
      void client.invalidateQueries({ queryKey: ["studies", "list"] })
      void client.invalidateQueries({ queryKey: ["runs", "status"] })
      onOpen(job.id)
    },
    onError: (error) => {
      message.error(error.message)
      void plan.refetch()
    },
  })
  function change(patch: Partial<StudySpec>) {
    onEdit({ name, spec: { ...spec, ...patch } })
  }
  function start() {
    if (!data || save.isPending) return
    const title = name.trim() || `${model ? "模型" : "物理"}特征 · ${count(data.count)} 块电池`
    modal.confirm({
      title: "确认数据来源并开始域分析？",
      okText: "确认分析",
      cancelText: "返回",
      content: (
        <>
          <p>
            源域 {data.sources} 块 · 目标域 {data.targets} 块 · 文件共 {size(data.bytes)}。预计复用 {data.cached}{" "}
            份缓存。
          </p>
          {data.network && <p>{data.network} · CUDA</p>}
          <p>将只读核对 PKL 文件和内容摘要，请确认数据来源可信。任务在服务器执行，关闭页面后继续。</p>
        </>
      ),
      onOk: () => save.mutateAsync({ name: title, key: data.key, trusted: true, spec }),
    })
  }
  return (
    <div className="study-setup">
      <div className="study-row">
        <Segmented<StudySpec["space"]>
          aria-label="特征来源"
          value={spec.space}
          options={[
            { label: "物理特征", value: "physical" },
            { label: "模型特征", value: "model" },
          ]}
          onChange={(space) =>
            change({
              space,
              level: space === "model" ? "cell" : "cycle",
              method: space === "model" ? "tsne" : "pca",
              weights: undefined,
              random: undefined,
              groups: [],
              exclude: [],
            })
          }
        />
        <Input
          className="study-name"
          aria-label="分析名称"
          placeholder="分析名称（留空自动命名）"
          maxLength={100}
          value={name}
          onChange={(e) => onEdit({ name: e.target.value, spec })}
        />
      </div>
      <p className="context">
        {model
          ? "比较模型编码后的电池表示、源域最近邻及目标域覆盖范围。"
          : "从充放电记录提取电压、倍率、容量、温度等特征，比较分布差异。无需训练或选择模型。"}
      </p>
      <div className="study-row">
        <h2>选择分组</h2>
        <Button
          type="text"
          size="small"
          icon={<RefreshCw size={14} />}
          loading={groups.isFetching}
          onClick={() => client.invalidateQueries({ queryKey: ["studies"] })}
        >
          刷新
        </Button>
        <span className="spacer" />
        <button type="button" className="link" onClick={onDatasets}>
          管理数据集与划分
        </button>
      </div>
      {groups.error && <Alert type="error" title={groups.error.message} />}
      {groups.data?.length === 0 && <p>请先从电池目录添加数据源。</p>}
      <Groups spec={spec} groups={groups.data ?? []} onChange={change} />
      {model && <Network onWeights={onWeights} spec={spec} onChange={change} />}
      <h2>分析设置</h2>
      <Parameters spec={spec} onChange={change} />
      <section className="study-preview">
        {reader.blocked && reader.notice}
        {training.blocked && training.notice}
        {valid && spec === delayed && plan.error && <Alert type="error" title={plan.error.message} />}
        <div className="study-row">
          {data ? (
            <strong>
              源域 {count(data.sources)} 块 · 目标域 {count(data.targets)} 块 · 共 {size(data.bytes)}
            </strong>
          ) : valid && !plan.error ? (
            <Spin size="small" />
          ) : (
            <span className="context">
              {valid ? "请核对以上选择" : `请选择不同的源域、目标域${model ? "和模型来源" : ""}`}
            </span>
          )}
          <span className="spacer" />
          <Button
            type="primary"
            disabled={!data || reader.blocked || training.blocked || !!plan.error || plan.isFetching}
            loading={save.isPending}
            icon={<Play size={14} />}
            onClick={start}
          >
            开始分析
          </Button>
        </div>
        {data && (
          <>
            <div className="context">
              本机缓存预计可复用 {count(data.cached)} / {count(data.count)} 份，按需提取{" "}
              {count(data.count - data.cached)} 份。
              {data.duplicates > 0 && `同一域已去重 ${count(data.duplicates)} 份。`}
            </div>
            <Progress size="small" showInfo={false} percent={(data.cached * 100) / data.count} />
            <details>
              <summary>各组文件与缓存</summary>
              {data.groups.map((g) => (
                <div key={g.key} className="study-row">
                  <span>
                    {spec.sources.includes(g.key) ? "源" : "目标"} · {g.name}
                  </span>
                  <span className="spacer" />
                  <span className="context">
                    {g.cached} / {g.count} 份可用缓存
                  </span>
                </div>
              ))}
            </details>
          </>
        )}
      </section>
    </div>
  )
}
