import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Segmented, Spin } from "antd"
import { Download, Play, Square } from "lucide-react"
import { useMemo, useState } from "react"
import { shortenedWindow } from "../../../contracts/compute/transfer"
import { partitionLabel } from "../../../contracts/http/datasets"
import type { Partition } from "../../../contracts/http/experiments"
import type { Analysis, AnalyzeDomains, Projection, TransferConfig } from "../../../contracts/http/transfer"
import { request } from "../../api/http"
import { saveCopy } from "../../editor/documents"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { downloadPrefix } from "../../ui/format"
import { yamlFor } from "../experiments/yaml"
import { Differences } from "./Differences"
import "./transfer.css"

const Scatter = feature(() => import("../../charts/Scatter"))
const percentage = (v: number) => `${(v * 100).toFixed(2)}%`

export function ProjectionResults({ report, dark, title }: { report: Projection; dark: boolean; title: string }) {
  const [tab, setTab] = useState("模型特征")
  const [selected, setSelected] = useState("")
  const { message } = App.useApp()
  const series = useMemo(
    () =>
      (["source", "target"] as const).map((domain) => ({
        name: domain === "source" ? "源域" : "目标域",
        points: report.coordinates.filter((p) => p.domain === domain).map((p) => ({ ...p, key: p.id })),
      })),
    [report],
  )
  const save = async () => {
    try {
      message.success(
        await saveCopy(
          `${downloadPrefix({ name: `域分析 · ${title}`, createdAt: Date.now() })}.json`,
          JSON.stringify(report, null, 2),
        ),
      )
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) message.error("诊断结果保存失败。")
    }
  }
  const point = report.coordinates.find((p) => p.id === selected)
  const model = tab === "模型特征"
  return (
    <>
      <div className="domain-selection">
        <Segmented options={["模型特征", "早期信号"]} value={tab} onChange={setTab} />
        <span className="context">
          源域 {report.sourceCount} 块 · 目标域 {report.targetCount} 块
        </span>
        <span className="spacer" />
        <Button icon={<Download size={14} />} onClick={() => void save()}>
          导出诊断
        </Button>
      </div>
      {model ? (
        <>
          <p className="fine-print">
            同一源模型、同一层特征。合并两域样本后中心化，再做主成分分析。Transformer 的跨圈特征先按圈取均值。下表按 KS
            距离列出差异最大的 8 个特征维度。
          </p>
          {report.explained[0] > 0 ? (
            <>
              <div className="domain-selection context">
                <span>PC2 · {percentage(report.explained[1])}</span>
                <span className="link">● 源域</span>
                <span className="positive">◆ 目标域</span>
                <span>{point?.name ?? "点击散点查看电芯名称"}</span>
              </div>
              <AsyncView label="特征投影">
                <Scatter
                  dark={dark}
                  className="domain-plot"
                  label="两个域的训练电芯特征投影"
                  axis={`PC1 · ${percentage(report.explained[0])}`}
                  onPick={setSelected}
                  series={series}
                />
              </AsyncView>
            </>
          ) : (
            <p className="context">所有样本的特征相同，没有可显示的主成分差异。</p>
          )}
        </>
      ) : (
        <p className="fine-print">
          使用前 {report.cycles} 条循环记录，每圈 {report.points}{" "}
          点。倍率和归一化电压取相应阶段均值。容量按每条放电记录的最大相对容量计算。变化量为末条减首条。
        </p>
      )}
      <Differences
        items={model ? report.embedding : report.early}
        source={report.sourceCount}
        target={report.targetCount}
      />
      <p className="fine-print">
        {report.version} · 每域按种子 {report.seed} 确定顺序，最多取 512 块电芯与 64 MiB 数值输入。
      </p>
    </>
  )
}

export function ActiveDiagnosis({ data, refetch }: { data: Analysis; refetch: () => void }) {
  const { message } = App.useApp()
  const stop = useMutation({
    mutationFn: (job: string) => request<Analysis>(`transfer/analyses/${job}/cancel`, { method: "POST" }),
    onSuccess: () => refetch(),
    onError: (e) => void message.error(e.message),
  })
  return (
    <Alert
      type="info"
      icon={<Spin size="small" />}
      showIcon
      title={data.message}
      action={
        <Button danger onClick={() => stop.mutate(data.id)} loading={stop.isPending} icon={<Square size={12} />}>
          取消
        </Button>
      }
    />
  )
}

export function ProjectionPanel({
  config,
  size,
  dark,
  target,
}: {
  config: TransferConfig
  size: number
  dark: boolean
  target: Partition
}) {
  const [id, setId] = useState("")
  const { modal, message } = App.useApp()
  const client = useQueryClient()
  const key = [
    "projection",
    config.source_run_id,
    config.source_checkpoint,
    config.source_sha256,
    config.split_id,
    config.seed,
    config.early_cycles,
    size,
    id,
  ]
  const cutoff = shortenedWindow(config)
  const path = `transfer/${config.source_run_id}/projection/${config.split_id}?seed=${config.seed}&size=${size}&checkpoint=${config.source_checkpoint}${cutoff ? `&cutoff=${cutoff}` : ""}`
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: key,
    staleTime: 0,
    queryFn: ({ signal }) => request<Analysis | null>(id ? `transfer/analyses/${id}` : path, { signal }),
    refetchInterval: (q) =>
      q.state.data && (q.state.data.state === "queued" || q.state.data.state === "preparing") ? 1100 : false,
  })
  const start = useMutation({
    mutationFn: () => {
      const body: AnalyzeDomains = { size, yaml: yamlFor(config, target, "域诊断"), trusted: true }
      return request<Analysis>("transfer/analyses", { method: "POST", body: JSON.stringify(body) })
    },
    onSuccess: (job) => {
      client.setQueryData([...key.slice(0, -1), job.id], job)
      void client.invalidateQueries({ queryKey: ["runs", "status"] })
      setId(job.id)
    },
    onError: (e) => void message.error(e.message),
  })
  if (isLoading) return <Spin />
  if (error)
    return <Alert type="error" title={error.message} action={<Button onClick={() => void refetch()}>重试</Button>} />
  if (data?.result) {
    if (data.result.cycles !== config.early_cycles || data.result.points !== config.points_per_cycle)
      return <Alert type="error" title="诊断的观察窗口与当前配置不符，请核对源模型。" />
    if (data.result.digest !== config.source_sha256)
      return <Alert type="error" title="源权重摘要不匹配，请核对配置。" />
    return <ProjectionResults title={partitionLabel(target)} report={data.result} dark={dark} />
  }
  if (data && (data.state === "queued" || data.state === "preparing"))
    return <ActiveDiagnosis data={data} refetch={refetch} />
  return (
    <>
      {data && <Alert type={data.state === "failed" ? "error" : "warning"} title={data.message} />}
      <p className="fine-print">
        使用前 {config.early_cycles}{" "}
        条循环记录，分析充放电倍率、相对容量及其变化，并用源模型提取特征、显示主成分投影。结果会保存，关闭此面板后任务继续。
      </p>
      <Button
        type="primary"
        icon={<Play size={15} />}
        loading={start.isPending}
        onClick={() =>
          modal.confirm({
            title: "确认两域数据来源并计算特征？",
            content:
              "将只读解析源域和目标域的训练电芯 PKL。请确认两域文件来源可信。每域最多取 512 块电芯，输入上限 64 MiB，按种子选取。不使用验证、测试电芯或 EOL 作为输入。",
            okText: "确认并计算",
            cancelText: "取消",
            onOk: () => start.mutateAsync(),
          })
        }
      >
        计算信号与模型特征
      </Button>
      {start.error && <p className="negative">{start.error.message}</p>}
    </>
  )
}
