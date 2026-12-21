import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Segmented, Table, type TableProps } from "antd"
import { Download, Square } from "lucide-react"
import { useMemo, useState } from "react"
import { higherIsBetter, metricLabel, metricUnit, primaryMetric } from "../../../contracts/compute/metrics"
import {
  isControl,
  isTransfer,
  methodName,
  trainingEpochs,
  transferRunCount,
  transferSeeds,
} from "../../../contracts/compute/transfer"
import { active, type RunDetail, type SeriesEntry } from "../../../contracts/http/runs"
import { request } from "../../api/http"
import { saveCopy } from "../../editor/documents"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { downloadPrefix, predictionLabel, signed } from "../../ui/format"
import { metricTitle, scoreText } from "../../ui/metrics"
import { stateNames } from "../runs/queries"
import { baselineKey, curveSummary, improvement, learningCurves, testScore, validationScore } from "./learning"

const LearningCurves = feature(() => import("./LearningCurves"))

interface Props {
  dark: boolean
  run: RunDetail
  rows: SeriesEntry[]
  onSource?: (id: string) => void
  onOpen: (id: string) => void
  onCompare: (id: string, reference: string) => void
}

export function Series({ dark, run, rows, onSource, onOpen, onCompare }: Props) {
  const id = run.id
  const { modal, message } = App.useApp()
  const client = useQueryClient()
  const main = rows.filter((r) => !isControl(r.trial))
  const cancel = useMutation({
    mutationFn: () => request<SeriesEntry[]>(`runs/${id}/series/cancel`, { method: "POST" }),
    onError: (e) => void message.error(e.message),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["series"] })
      void client.invalidateQueries({ queryKey: ["runs"] })
      void client.invalidateQueries({ queryKey: ["experiments"] })
      void client.invalidateQueries({ queryKey: ["run"] })
    },
  })
  const [view, setView] = useState<"table" | "curves">("table")
  const [target, setTarget] = useState<number | null>(null)
  const [seed, setSeed] = useState<number>()
  const [picked, setPicked] = useState<string>()
  const options = run.config.metrics ?? run.metrics?.requested ?? []
  const metric = options.find((m) => m.name === picked) ?? primaryMetric(run.config) ?? options[0]
  const pool = run.targetPool ?? 0
  const curves = useMemo(
    () =>
      pool && metric && isTransfer(run.config) ? learningCurves(run.config, rows, pool, metric, target, seed) : [],
    [run.config, rows, pool, metric, target, seed],
  )
  if (!run.trial || !isTransfer(run.config)) return null
  const config = run.config
  if (!metric) return <Alert type="info" title="未配置对照指标" />
  const higher = higherIsBetter(config, metric)
  const benefit = (row: SeriesEntry, reference?: SeriesEntry) => {
    const gain = improvement(row, reference, metric, higher)
    if (gain == null) return "—"
    return <span className={gain > 0 ? "positive" : gain < 0 ? "negative" : "context"}>{signed(gain)}</span>
  }
  const seeds = transferSeeds(config)
  const repeated = seeds.length > 1
  const selected =
    seed === undefined ? rows : rows.filter((r) => r.trial?.method === "direct" || r.trial?.seed === seed)
  const direct = rows.findLast((r) => r.trial?.method === "direct")
  const baseline = new Map(
    rows.filter((r) => r.trial?.method === "scratch").map((r) => [baselineKey(r, config.seed), r]),
  )
  const pending = rows.filter((r) => active(r.state)).length
  const unequal = rows.some((r) => r.testKey !== run.testKey)
  const columns: TableProps<SeriesEntry>["columns"] = [
    {
      title: "策略",
      width: 165,
      render: (_, r) => (
        <button className="link" type="button" onClick={() => onOpen(r.id)}>
          {r.trial ? methodName[r.trial.method] : "查看详情"}
        </button>
      ),
    },
    ...(repeated
      ? [
          {
            title: "Seed",
            width: 88,
            render: (_: unknown, r: SeriesEntry) => (r.trial?.method === "direct" ? "—" : r.trial?.seed),
          },
        ]
      : []),
    { title: "训练电芯", width: 78, align: "right", render: (_, r) => r.trial?.trainCount || "—" },
    {
      title: "状态",
      width: 80,
      render: (_, r) => (
        <span title={r.message} className={r.state === "failed" ? "negative" : active(r.state) ? "link" : "context"}>
          {r.state === "training" ? `Epoch ${r.epoch}/${trainingEpochs(config, r.trial)}` : stateNames[r.state]}
        </span>
      ),
    },
    {
      title: `验证 ${metricTitle(metric)}`,
      width: 136,
      align: "right",
      render: (_, r) => scoreText(validationScore(r, metric), ""),
    },
    {
      title: `测试 ${metricTitle(metric)}`,
      width: 136,
      align: "right",
      render: (_, r) => <strong>{scoreText(testScore(r, metric), "")}</strong>,
    },
    {
      title: "较源模型",
      hidden: direct?.state !== "succeeded",
      width: 91,
      align: "right",
      render: (_, r) => benefit(r, direct),
    },
    {
      title: "较从头训练",
      hidden: ![...baseline.values()].some((r) => r.state === "succeeded"),
      width: 97,
      align: "right",
      render: (_, r) => benefit(r, baseline.get(baselineKey(r, config.seed))),
    },
    {
      title: "逐电芯对比",
      hidden: direct?.state !== "succeeded" && ![...baseline.values()].some((r) => r.state === "succeeded"),
      width: 121,
      render: (_, r) => {
        const other = baseline.get(baselineKey(r, config.seed))
        if (r.state !== "succeeded" || !r.metrics || r.id === direct?.id || unequal) return "—"
        return (
          <div className="run-row">
            {direct?.state === "succeeded" && direct.metrics && (
              <button className="link" type="button" onClick={() => onCompare(r.id, direct.id)}>
                源模型
              </button>
            )}
            {other?.state === "succeeded" && other.metrics && other.id !== r.id && (
              <button className="link" type="button" onClick={() => onCompare(r.id, other.id)}>
                从头训练
              </button>
            )}
          </div>
        )
      },
    },
  ]
  const save = async () => {
    try {
      message.success(
        await saveCopy(
          `${downloadPrefix(run)}-transfer.json`,
          JSON.stringify(
            {
              source: config.source_run_id,
              config,
              counts: run.counts.test,
              measure: {
                ...metric,
                unit: metricUnit(metric),
                gainUnit: metricUnit(metric, true),
                higherIsBetter: higher,
              },
              targetPool: pool,
              validationTarget: target,
              seeds,
              learningCurves:
                unequal || !pool ? undefined : curveSummary(learningCurves(config, rows, pool, metric, target)),
              trials: rows,
            },
            null,
            2,
          ),
        ),
      )
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) message.error("无法保存对比表，请检查下载目录。")
    }
  }
  return (
    <>
      {main.length < transferRunCount(config) && (
        <Alert
          type="warning"
          showIcon
          title={`历史微调缺少 ${transferRunCount(config) - main.length} 项，仅展示保留的结果。`}
        />
      )}
      <div className="run-row report-heading">
        <h2>
          微调完成 {main.filter((r) => r.state === "succeeded").length} / {transferRunCount(config)}{" "}
          {rows.length > main.length && ` · 对照 ${rows.length - main.length} 项`}
        </h2>
        {onSource && (
          <button className="link" type="button" onClick={() => onSource(config.source_run_id)}>
            {run.trial?.importedSource ? "查看源权重" : "查看源实验"}
          </button>
        )}
        <span className="spacer" />
        <Segmented<"table" | "curves">
          aria-label="迁移结果展示"
          value={view}
          onChange={setView}
          options={[
            { label: "对照明细", value: "table" },
            { label: "样本量分析", value: "curves", disabled: unequal || !pool },
          ]}
        />
        {pending > 1 && (
          <Button
            danger
            loading={cancel.isPending}
            icon={<Square size={13} />}
            onClick={() =>
              modal.confirm({
                title: "停止全部迁移任务？",
                content: `停止或取消剩余 ${pending} 项任务。已完成的结果会保留。`,
                okText: "停止整组",
                cancelText: "返回",
                okButtonProps: { danger: true },
                onOk: () => cancel.mutateAsync(),
              })
            }
          >
            停止整组
          </Button>
        )}
        <Button icon={<Download size={14} />} onClick={() => void save()}>
          导出对照表
        </Button>
      </div>
      <div className="run-row report-heading">
        <Segmented<string>
          className="metric-options"
          aria-label="迁移对照指标"
          options={options.map((m) => ({ value: m.name, label: metricLabel(m) }))}
          value={metric.name}
          onChange={(value) => {
            setPicked(value)
            setTarget(null)
          }}
        />
        <span className="context">
          {predictionLabel(run.config)} · {higher ? "越高越好" : "越低越好"} · 收益为正表示改进（
          {metricUnit(metric, true)}）
        </span>
      </div>
      {repeated && (
        <div className="run-row report-heading">
          <span>Seed</span>
          <Segmented<string>
            aria-label="按训练种子查看"
            value={String(seed ?? "all")}
            onChange={(value) => setSeed(value === "all" ? undefined : Number(value))}
            options={[{ value: "all", label: "全部" }, ...seeds.map((n) => ({ value: String(n), label: String(n) }))]}
          />
          <span className="context">收益按相同种子和样本量配对。导出包含全部种子。</span>
        </div>
      )}
      {unequal ? (
        <Alert type="warning" title="组内测试条件不一致，请先核对测试数据和观察窗口。" />
      ) : view === "curves" ? (
        <AsyncView label="样本量分析">
          <LearningCurves
            dark={dark}
            curves={curves}
            metric={metric}
            higher={higher}
            pool={pool}
            target={target}
            onTarget={setTarget}
            onOpen={onOpen}
          />
        </AsyncView>
      ) : null}
      {(view === "table" || unequal) && (
        <Table<SeriesEntry>
          columns={columns}
          dataSource={selected.toSorted((a, b) => Number(isControl(a.trial)) - Number(isControl(b.trial)))}
          pagination={false}
          rowKey="id"
          size="small"
          scroll={{ x: "max-content" }}
          onRow={(r) => ({
            style: { cursor: "pointer" },
            onClick: (e) => {
              if (!(e.target as HTMLElement).closest("button,a") && !window.getSelection()?.toString()) onOpen(r.id)
            },
          })}
        />
      )}
      <p className="fine-print">
        按验证集选择方案，测试集用于最终比较。
        {run.counts.test < 10 && "测试电芯不足 10 块，结果仅描述当前样本。"}
      </p>
    </>
  )
}
