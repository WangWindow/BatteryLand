import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeftRight, Check, Database, Loader2, Play, Server } from "lucide-react"
import { useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import type { Split } from "@/api/types"
import { ErrorNotice, Loading } from "@/components/common"
import { PageHeader, PageShell, Panel } from "@/components/layout"
import { Button } from "@/components/ui/button"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { demoClients, demoSplits, demoStages, startDemo } from "@/features/federated-room/demo"
import { invalidateQueries, qk } from "@/lib/query-keys"
import { cn } from "@/lib/utils"

function ClientData({
  name,
  items,
  selected,
  change,
  locked,
}: {
  name: string
  items: Split[]
  selected?: Split
  change: (id: string) => void
  locked: boolean
}) {
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <Database className="size-4 text-primary" />
          {name}
        </span>
      }
      bodyClassName="flex flex-col gap-4"
    >
      <NativeSelect
        aria-label={`${name} 数据集划分`}
        className="w-full min-w-0"
        disabled={locked}
        value={selected?.id ?? ""}
        onChange={(event) => change(event.target.value)}
      >
        <NativeSelectOption value="" disabled>
          选择数据集划分
        </NativeSelectOption>
        {items.map((item) => (
          <NativeSelectOption key={item.id} value={item.id}>
            {item.name} · v{item.version}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <dl className="grid grid-cols-3 gap-2 text-xs text-muted-foreground">
        {Object.entries({ train: "训练", val: "验证", test: "测试" }).map(([key, label]) => (
          <div key={key}>
            <dt>{label}电池</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums text-foreground">
              {selected?.counts[key] ?? "—"}
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  )
}

export default function FederatedDemoPage() {
  const navigate = useNavigate()
  const client = useQueryClient()
  const [left, setLeft] = useState("")
  const [right, setRight] = useState("")
  const [rounds, setRounds] = useState(2)
  const [stage, setStage] = useState(0)
  const [experiment, setExperiment] = useState("")
  const datasets = useQuery({
    queryKey: qk.demoSplits(),
    queryFn: ({ signal }) => demoSplits(signal),
    staleTime: 0,
  })
  const items = datasets.data ?? []
  const selected = (id: string, preferred: string) =>
    id
      ? items.find((item) => item.id === id)
      : items.find((item) => item.origin === "builtin" && item.name === preferred)
  const a = selected(left, "CALCE")
  const b = selected(right, "HNEI")
  const launch = useMutation({
    mutationFn: (pair: [Split, Split]) => startDemo(pair, rounds, setStage, setExperiment),
    onSettled: () => {
      void invalidateQueries(client, qk.experimentsPrefix(), qk.federatedServer())
    },
  })
  const locked = launch.isPending || Boolean(experiment)
  const problem =
    items.length < 2
      ? "需要两份训练、验证和测试组均非空的可用划分。"
      : !a || !b
        ? "请为两个客户端分别选择数据。"
        : a.id === b.id
          ? "客户端不能选用同一份划分。"
          : null
  return (
    <PageShell>
      <PageHeader
        title="双客户端演示"
        back={{ label: "返回联邦实验", to: "/federated/experiments" }}
        meta="同机双进程 · DeepPlatform · CPMLP · 前 10 圈预测寿命"
      />
      <ErrorNotice error={datasets.error} />
      {datasets.isPending ? (
        <Loading />
      ) : (
        <>
          <div className="grid items-center gap-3 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)]">
            <ClientData name={demoClients[0]} items={items} selected={a} change={setLeft} locked={locked} />
            <ArrowLeftRight
              aria-hidden="true"
              className="size-5 justify-self-center text-muted-foreground rotate-90 lg:rotate-0"
            />
            <Panel
              className="border-primary/40"
              title={
                <span className="flex items-center gap-2">
                  <Server className="size-4 text-primary" />
                  聚合服务 · FedAvg
                </span>
              }
              bodyClassName="flex flex-col gap-3"
            >
              <p className="text-sm">
                每轮下发同一模型，两个客户端各训练 1 轮。服务端按样本数加权平均模型参数。
              </p>
              <label htmlFor="demo-rounds" className="flex items-center justify-between gap-2 text-sm">
                聚合轮数
                <NativeSelect
                  id="demo-rounds"
                  value={rounds}
                  disabled={locked}
                  onChange={(event) => setRounds(Number(event.target.value))}
                >
                  {[2, 3, 5].map((n) => (
                    <NativeSelectOption key={n} value={n}>
                      {n} 轮
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
            </Panel>
            <ArrowLeftRight
              aria-hidden="true"
              className="size-5 justify-self-center text-muted-foreground rotate-90 lg:rotate-0"
            />
            <ClientData name={demoClients[1]} items={items} selected={b} change={setRight} locked={locked} />
          </div>
          <Panel title="运行演示" bodyClassName="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">
              启动前会检查两份划分是否包含重复电池。工作台将启动或复用本机聚合服务，创建实验并依次加入两个客户端。客户端在本机读取电池文件，向聚合服务上传模型更新、样本数和指标。
            </p>
            {problem && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {problem}
                <Link className="text-primary hover:underline" to="/data?view=datasets">
                  管理划分
                </Link>
                <Button variant="outline" size="sm" onClick={() => datasets.refetch()}>
                  刷新划分
                </Button>
              </div>
            )}
            {(launch.isPending || launch.isError) && (
              <ol className="flex flex-wrap gap-x-5 gap-y-2 text-xs" aria-live="polite">
                {demoStages.map((label, i) => (
                  <li
                    className={cn(
                      "flex items-center gap-1",
                      stage === i ? "font-medium" : "text-muted-foreground",
                    )}
                    key={label}
                  >
                    {stage > i ? (
                      <Check className="size-4 text-success" />
                    ) : stage === i && launch.isPending ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      i + 1
                    )}{" "}
                    {label}
                  </li>
                ))}
              </ol>
            )}
            <ErrorNotice error={launch.error} />
            <div className="flex flex-wrap items-center gap-3">
              {experiment && launch.isError ? (
                <Button asChild>
                  <Link to={`/experiments/${experiment}`}>查看已创建的实验，手动加入或停止</Link>
                </Button>
              ) : (
                <Button
                  disabled={locked || Boolean(problem)}
                  onClick={() => {
                    if (a && b) {
                      launch.mutate([a, b], {
                        onSuccess: (id) => navigate(`/experiments/${id}`, { replace: true }),
                      })
                    }
                  }}
                >
                  {launch.isPending ? <Loader2 className="animate-spin" /> : <Play />}
                  {launch.isPending ? "正在准备演示…" : "启动演示"}
                </Button>
              )}
              <span className="text-xs text-muted-foreground">
                {launch.isPending
                  ? "请保留此页，加入完成后自动打开实验详情。"
                  : "需要训练环境和可用 GPU。演示结果将保存在联邦实验列表中。"}
                {experiment && launch.isPending && (
                  <Link
                    className="ml-1 text-primary hover:underline"
                    to={`/experiments/${experiment}`}
                    target="_blank"
                  >
                    在新标签页查看排队和启动日志
                  </Link>
                )}
              </span>
            </div>
          </Panel>
        </>
      )}
    </PageShell>
  )
}
