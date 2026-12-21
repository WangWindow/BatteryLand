import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Segmented, Select, Spin } from "antd"
import { useState } from "react"
import { supportsEmbedding } from "../../../contracts/compute/components/catalog"
import { transferSeeds, transferSizes } from "../../../contracts/compute/transfer"
import { partitionLabel } from "../../../contracts/http/datasets"
import type { Partition } from "../../../contracts/http/experiments"
import type { Domain, SourceModel, TransferConfig, Trial } from "../../../contracts/http/transfer"
import { registryQuery } from "../components/queries"
import { partitionsQuery } from "../experiments/queries"
import { Differences } from "./Differences"
import { ProjectionPanel } from "./ProjectionPanel"
import { domainQuery, sourcesQuery } from "./queries"
import "./transfer.css"

function materials(domain: Domain) {
  return Object.entries(domain.materials)
    .sort((a, b) => b[1] - a[1])
    .map(([key, n]) => `${key} ${n} 块`)
    .join("，")
}

/** 打开域分析才读取训练成员。选择实验本身不会触发分析或模型推理。 */
export function RunDomains({ config, dark, trial }: { config: TransferConfig; dark: boolean; trial: Trial | null }) {
  const sources = useQuery(sourcesQuery)
  const parts = useQuery(partitionsQuery({ source: config.source_run_id, cutoff: config.early_cycles }))
  if (sources.isLoading || parts.isLoading) return <Spin />
  const error = sources.error ?? parts.error
  if (error)
    return (
      <Alert
        type="error"
        title={error.message}
        action={
          <Button
            onClick={() => {
              void sources.refetch()
              void parts.refetch()
            }}
          >
            重试
          </Button>
        }
      />
    )
  const source = sources.data?.find((s) => s.id === config.source_run_id)
  const target = parts.data?.find((p) => p.id === config.split_id)
  if (!source || !target) return <Alert type="info" title="无法读取源模型或目标划分，已保存的实验结果仍可查看。" />
  if (!source.config.split_id) return <Alert type="info" title="外部权重没有源域训练成员，无法对比两个域。" />
  return <Domains dark={dark} config={config} source={source} target={target} trial={trial} />
}

export function Domains({
  dark,
  config,
  source,
  target,
  trial,
}: {
  dark: boolean
  config: TransferConfig
  source: SourceModel
  target: Partition
  trial?: Trial | null
}) {
  const catalog = useQuery(registryQuery).data
  const [tab, setTab] = useState("工况与标签")
  const [size, setSize] = useState<number>(trial?.trainCount ?? 0)
  const seeds = transferSeeds(config)
  const [seedChoice, setSeedChoice] = useState(trial?.seed ?? config.seed)
  const seed = seeds.includes(seedChoice) ? seedChoice : config.seed
  const sizes = transferSizes(config, target.counts.train).filter((n) => n > 0 && n <= target.counts.train)
  const selected = size && sizes.includes(size) ? size : Math.max(...sizes)
  const { data, error, isLoading, refetch } = useQuery({
    ...domainQuery(source.id, target.id, seed, selected, config.early_cycles),
    enabled: !!sizes.length,
  })
  if (!sizes.length) return <Alert type="info" title="观察窗口下没有符合当前样本量的训练电芯。" />
  return (
    <section aria-label="域差异诊断" className="experiment-domains">
      <div className="domain-selection">
        <label htmlFor="domain-size">目标域训练电芯</label>
        <Select
          id="domain-size"
          value={selected}
          onChange={setSize}
          options={sizes.map((v) => ({ value: v, label: `${v} 块` }))}
        />
        {seeds.length > 1 ? (
          <>
            <label htmlFor="domain-seed">训练种子</label>
            <Select
              id="domain-seed"
              value={seed}
              onChange={setSeedChoice}
              options={seeds.map((value) => ({ value, label: String(value) }))}
            />
          </>
        ) : (
          <span className="context">训练种子 {seed}</span>
        )}
        <span className="context">仅训练成员</span>
      </div>
      {isLoading && <Spin />}
      {error && (
        <Alert type="error" title={error.message} action={<Button onClick={() => void refetch()}>重试</Button>} />
      )}
      {data && (
        <>
          <dl className="metadata">
            <dt>源域</dt>
            <dd>
              {partitionLabel(source)} · {data.source.members} 块 · {materials(data.source)}
            </dd>
            <dt>目标域</dt>
            <dd>
              {partitionLabel(target)} · {data.target.members} 块 · {materials(data.target)}
            </dd>
          </dl>
          {Math.min(data.source.members, data.target.members) < 10 && (
            <p className="caution">至少一个域不足 10 块训练电芯，少数样本就能改变分布。</p>
          )}
          <div className="domain-selection domain-switch">
            <Segmented value={tab} onChange={setTab} options={["工况与标签", "信号与模型特征"]} />
          </div>
          {tab === "工况与标签" ? (
            <>
              <Differences items={data.numeric} source={data.source.members} target={data.target.members} />
              <p className="fine-print">
                取自数据版本中冻结的 BatteryLife
                元数据、质量检查记录和训练标签。温度范围来自整份训练记录，仅用于描述工况。模型输入仍限定在前{" "}
                {config.early_cycles} 条循环记录。
              </p>
            </>
          ) : !supportsEmbedding(source.config, catalog) ? (
            <Alert type="info" title="这组模型与数据工厂不支持特征诊断。" />
          ) : (
            <ProjectionPanel
              target={target}
              key={`${config.source_sha256}-${config.split_id}-${config.early_cycles}-${seed}-${selected}`}
              dark={dark}
              config={{ ...config, seed, seed_repeats: 1 }}
              size={selected}
            />
          )}
        </>
      )}
    </section>
  )
}
