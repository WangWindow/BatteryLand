import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Drawer, Segmented, Select, Spin } from "antd"
import { ChartNoAxesCombined } from "lucide-react"
import { useState } from "react"
import { transferSeeds, transferSizes } from "../../../contracts/compute/transfer"
import { partitionLabel } from "../../../contracts/http/datasets"
import type { Partition } from "../../../contracts/http/experiments"
import type { Domain, SourceModel, TransferConfig } from "../../../contracts/http/transfer"
import { Differences } from "./Differences"
import { ProjectionPanel } from "./ProjectionPanel"
import { domainQuery } from "./queries"
import "./transfer.css"

function materials(domain: Domain) {
  return Object.entries(domain.materials)
    .sort((a, b) => b[1] - a[1])
    .map(([key, n]) => `${key} ${n} 块`)
    .join("，")
}

export function Domains({
  dark,
  config,
  source,
  target,
}: {
  dark: boolean
  config: TransferConfig
  source: SourceModel
  target: Partition
}) {
  const [tab, setTab] = useState("工况与标签")
  const [open, setOpen] = useState(false)
  const [size, setSize] = useState<number>()
  const seeds = transferSeeds(config)
  const [seedChoice, setSeedChoice] = useState(config.seed)
  const seed = seeds.includes(seedChoice) ? seedChoice : config.seed
  const sizes = transferSizes(config, target.counts.train).filter((n) => n > 0 && n <= target.counts.train)
  const selected = size && sizes.includes(size) ? size : Math.max(...sizes)
  const { data, error, isLoading, refetch } = useQuery({
    ...domainQuery(source.id, target.id, seed, selected, config.early_cycles),
    enabled: open && !!sizes.length,
  })
  return (
    <>
      <Button icon={<ChartNoAxesCombined size={15} />} disabled={!sizes.length} onClick={() => setOpen(true)}>
        诊断域差异
      </Button>
      <Drawer open={open} onClose={() => setOpen(false)} size="min(910px,98vw)" title="域差异诊断">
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
            ) : config.extensions?.model ? (
              <Alert type="info" title="该自定义模型没有内置的中间特征接口，请使用工况与标签对比。" />
            ) : (
              open && (
                <ProjectionPanel
                  target={target}
                  key={`${config.source_sha256}-${config.split_id}-${config.early_cycles}-${seed}-${selected}`}
                  dark={dark}
                  config={{ ...config, seed, seed_repeats: 1 }}
                  size={selected}
                />
              )
            )}
          </>
        )}
      </Drawer>
    </>
  )
}
