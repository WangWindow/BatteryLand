import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Segmented, Spin, Table, type TableProps } from "antd"
import { Download, Square } from "lucide-react"
import { useMemo, useState } from "react"
import { isTransfer, methodName, transferSeeds } from "../../../contracts/compute/transfer"
import { active, type RunDetail, type SeriesEntry } from "../../../contracts/http/runs"
import { request } from "../../api/http"
import { saveCopy } from "../../editor/documents"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { decimal } from "../../ui/format"
import { stateNames } from "../runs/queries"
import { baselineKey, curveSummary, learningCurves } from "./learning"
import { seriesQuery } from "./queries"

const LearningCurves = feature(() => import("./LearningCurves"))

interface Props {
  dark: boolean
  run: RunDetail
  onWeight: (id: string) => void
  onOpen: (id: string) => void
  onCompare: (id: string, reference: string) => void
}

function benefit(current: SeriesEntry, reference?: SeriesEntry) {
  if (!current.metrics || !reference?.metrics || current.id === reference.id || current.testKey !== reference.testKey)
    return "—"
  const gain = reference.metrics.mae - current.metrics.mae
  return (
    <span className={Math.abs(gain) < 0.005 ? "context" : gain > 0 ? "positive" : "negative"}>
      {Math.abs(gain) < 0.005 ? "0.00" : `${gain > 0 ? "+" : ""}${decimal(gain)}`}
    </span>
  )
}

export function Series({ dark, run, onWeight, onOpen, onCompare }: Props) {
  const id = run.trial?.series ?? run.id
  const { modal, message } = App.useApp()
  const client = useQueryClient()
  const { data: rows = [], error, isLoading, refetch } = useQuery(seriesQuery(id))
  const cancel = useMutation({
    mutationFn: () => request<SeriesEntry[]>(`runs/${id}/series/cancel`, { method: "POST" }),
    onError: (e) => void message.error(e.message),
    onSuccess: (entries) => {
      client.setQueryData(seriesQuery(id).queryKey, entries)
      void client.invalidateQueries({ queryKey: ["runs"] })
      void client.invalidateQueries({ queryKey: ["run"] })
    },
  })
  const [view, setView] = useState<"table" | "curves">("table")
  const [target, setTarget] = useState<number | null>(null)
  const [seed, setSeed] = useState<number>()
  const pool = run.targetPool ?? 0
  const curves = useMemo(
    () => (pool && isTransfer(run.config) ? learningCurves(run.config, rows, pool, target, seed) : []),
    [run.config, rows, pool, target, seed],
  )
  if (isLoading) return <Spin />
  if (error)
    return <Alert type="error" title={error.message} action={<Button onClick={() => void refetch()}>重试</Button>} />
  if (!run.trial || !isTransfer(run.config)) return null
  const config = run.config
  const seeds = transferSeeds(config)
  const repeated = seeds.length > 1
  const selected =
    seed === undefined ? rows : rows.filter((r) => r.trial?.method === "direct" || r.trial?.seed === seed)
  const direct = rows.find((r) => r.trial?.method === "direct")
  const baseline = new Map(rows.filter((r) => r.trial?.method === "scratch").map((r) => [baselineKey(r), r]))
  const pending = rows.filter((r) => active(r.state)).length
  const unequal = rows.some((r) => r.testKey !== run.testKey)
  const columns: TableProps<SeriesEntry>["columns"] = [
    {
      title: "运行",
      width: 58,
      render: (_, r) => (
        <button className="link" type="button" onClick={() => onOpen(r.id)}>
          R{r.number}
        </button>
      ),
    },
    ...(repeated
      ? [
          {
            title: "种子",
            width: 88,
            render: (_: unknown, r: SeriesEntry) => (r.trial?.method === "direct" ? "—" : r.trial?.seed),
          },
        ]
      : []),
    { title: "训练电芯", width: 78, align: "right", render: (_, r) => r.trial?.trainCount ?? "—" },
    { title: "策略", width: 168, render: (_, r) => (r.trial ? methodName[r.trial.method] : "—") },
    {
      title: "状态",
      width: 80,
      render: (_, r) => (
        <span title={r.message} className={r.state === "failed" ? "negative" : active(r.state) ? "link" : "context"}>
          {r.state === "training" ? `${r.epoch}/${config.epochs} 轮` : stateNames[r.state]}
        </span>
      ),
    },
    { title: "验证 MAE", width: 92, align: "right", render: (_, r) => decimal(r.validation) },
    { title: "测试 MAE", width: 92, align: "right", render: (_, r) => <strong>{decimal(r.metrics?.mae)}</strong> },
    { title: "较源模型", width: 91, align: "right", render: (_, r) => benefit(r, direct) },
    { title: "较从头训练", width: 97, align: "right", render: (_, r) => benefit(r, baseline.get(baselineKey(r))) },
    {
      title: "逐电芯对比",
      width: 121,
      render: (_, r) => {
        const other = baseline.get(baselineKey(r))
        if (!r.metrics || r.id === direct?.id || unequal) return "—"
        return (
          <div className="run-row">
            {direct?.metrics && (
              <button className="link" type="button" onClick={() => onCompare(r.id, direct.id)}>
                源模型
              </button>
            )}
            {other?.metrics && other.id !== r.id && (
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
          `R${direct?.number ?? run.number}-transfer.json`,
          JSON.stringify(
            {
              source: config.source_run_id,
              config,
              counts: run.counts.test,
              measure: "mae (cycles)",
              targetPool: pool,
              validationTarget: target,
              seeds,
              learningCurves: unequal || !pool ? undefined : curveSummary(learningCurves(config, rows, pool, target)),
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
      <div className="run-row report-heading">
        <h2>
          目标域对照 · {rows.filter((r) => !!r.metrics).length} / {rows.length} 已完成
        </h2>
        <button
          className="link"
          type="button"
          onClick={() => (run.trial?.imported ? onWeight(config.source_run_id) : onOpen(config.source_run_id))}
        >
          来源 {run.trial.imported ? "W" : "R"}
          {run.trial.sourceNumber} · {config.source_checkpoint}
        </button>
        <span className="spacer" />
        <Segmented<"table" | "curves">
          aria-label="迁移结果展示"
          value={view}
          onChange={setView}
          options={[
            { label: "运行明细", value: "table" },
            { label: "样本量分析", value: "curves", disabled: unequal || !pool },
          ]}
        />
        {!!pending && (
          <Button
            danger
            loading={cancel.isPending}
            icon={<Square size={13} />}
            onClick={() =>
              modal.confirm({
                title: "停止整组迁移对照？",
                content: `停止或取消剩余 ${pending} 次运行。已完成的结果会保留。`,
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
      {repeated && (
        <div className="run-row report-heading">
          <span>训练种子</span>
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
        <Alert type="warning" title="组内测试条件不一致，请先核对测试标识。" />
      ) : view === "curves" ? (
        <AsyncView label="样本量分析">
          <LearningCurves
            dark={dark}
            curves={curves}
            pool={pool}
            target={target}
            onTarget={setTarget}
            onOpen={onOpen}
          />
        </AsyncView>
      ) : (
        <p className="fine-print">
          固定测试 {run.counts.test} 块。差值为对照 MAE 减当前 MAE，单位为圈。
          <span className="positive">正值表示误差减少</span>，<span className="negative">负值表示误差增加</span>
          。点击运行编号查看详情。
        </p>
      )}
      {(view === "table" || unequal) && (
        <Table<SeriesEntry>
          columns={columns}
          dataSource={selected}
          pagination={false}
          rowKey="id"
          size="small"
          scroll={{ x: repeated ? 965 : 877 }}
          rowClassName={(r) => (r.id === run.id ? "picked-estimate" : "")}
        />
      )}
      <p className="fine-print">
        各组使用同一份目标域测试划分。每个样本量与相同数量的从头训练对照。微调保留源模型的标签均值和尺度，从头训练用目标训练子集计算。请按验证集选择方案，避免根据测试结果反复调参。
        {run.counts.test < 10 && "测试电芯不足 10 块，结果仅描述当前样本。"}
      </p>
    </>
  )
}
