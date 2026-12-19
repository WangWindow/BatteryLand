import { useQuery } from "@tanstack/react-query"
import { Alert, Button, InputNumber, Select } from "antd"
import { ArrowLeftRight } from "lucide-react"
import { useId } from "react"
import { models } from "../../../contracts/http/experiments"
import type { StudyGroup, StudySpec } from "../../../contracts/http/studies"
import { sourceLabel } from "../../../contracts/http/weights"
import { count } from "../../ui/format"
import { weightsQuery } from "../models/queries"

interface Props {
  spec: StudySpec
  onChange: (patch: Partial<StudySpec>) => void
}

const labels = { folder: "数据源文件夹", version: "数据集版本", split: "划分分组" } as const

export function Groups({ spec, onChange, groups }: { groups: StudyGroup[] } & Props) {
  function pick(source: boolean) {
    const value = source ? spec.sources : spec.targets
    const other = new Set(source ? spec.targets : spec.sources)
    const available = groups.filter((g) => !other.has(g.key))
    const title = source ? "源域" : "目标域"
    const choices = Object.entries(labels)
      .map(([category, label]) => ({
        label,
        options: available
          .filter((g) => g.category === category)
          .map((g) => ({ value: g.key, label: `${g.name} · ${count(g.count)} 块` })),
      }))
      .filter((g) => g.options.length)
    function set(keys: string[]) {
      onChange(source ? { sources: keys } : { targets: keys })
    }
    const folders = available.filter((g) => g.category === "folder").map((g) => g.key)
    return (
      <div className="study-group">
        <div className="study-row">
          <strong>{title}</strong>
          <span className="context">{value.length} 组</span>
          <span className="spacer" />
          <button
            type="button"
            className="link"
            disabled={!folders.length || folders.length > 128}
            onClick={() => set(folders)}
          >
            全选可用文件夹
          </button>
        </div>
        <Select
          mode="multiple"
          aria-label={`${title}数据`}
          options={choices}
          value={value}
          maxTagCount={5}
          maxCount={128}
          allowClear
          placeholder={`选择${title}文件夹、版本或划分`}
          showSearch={{ optionFilterProp: "label" }}
          onChange={set}
        />
      </div>
    )
  }
  return (
    <div className="study-groups">
      {pick(true)}
      <Button
        title="交换源域和目标域"
        aria-label="交换源域和目标域"
        size="small"
        type="text"
        icon={<ArrowLeftRight size={16} />}
        onClick={() => onChange({ sources: spec.targets, targets: spec.sources })}
      />
      {pick(false)}
    </div>
  )
}

export function Network({ spec, onChange, onWeights }: Props & { onWeights: () => void }) {
  const query = useQuery(weightsQuery)
  const weights = (query.data ?? [])
    .filter((r) => !r.config.extensions?.model)
    // 研究功能用工作台自己的模型实现读取 npz 权重；平台的 checkpoint/ 暂不参与
    .flatMap((run) =>
      run.weights
        .filter((w): w is typeof w & { name: "best.npz" | "last.npz" } => w.name !== "checkpoint")
        .map((w) => ({
          value: `${run.id}/${w.name}`,
          label: `${sourceLabel(run)} · ${run.config.model} · ${run.name} · ${w.name}`,
          id: run.id,
          checkpoint: w.name,
          digest: w.digest,
          cycles: run.config.early_cycles,
          external: !!run.external,
        })),
    )
  const selected = spec.weights ? `${spec.weights.id}/${spec.weights.checkpoint}` : spec.random
  const current = weights.find((w) => w.value === selected)
  return (
    <>
      <div className="study-row">
        <strong>模型特征来源</strong>
        <Select
          aria-label="模型特征来源"
          className="study-model"
          placeholder="从模型库选择权重，或指定随机初始化"
          value={selected}
          status={spec.weights && !current && !query.isLoading ? "error" : undefined}
          showSearch={{ optionFilterProp: "label" }}
          loading={query.isLoading}
          options={[
            { label: "训练记录", options: weights.filter((w) => !w.external) },
            { label: "外部权重", options: weights.filter((w) => w.external) },
            { label: "随机初始化", options: models.map((value) => ({ value, label: `${value} · 随机初始化` })) },
          ].filter((g) => g.options.length)}
          onChange={(value) => {
            const item = weights.find((w) => w.value === value)
            if (item)
              onChange({
                weights: { id: item.id, checkpoint: item.checkpoint, digest: item.digest },
                random: undefined,
              })
            else onChange({ random: models.find((m) => m === value), weights: undefined })
          }}
        />
        <Button onClick={onWeights}>模型库</Button>
      </div>
      {query.error && <Alert type="error" title={query.error.message} />}
      {spec.random && <p className="caution">使用未训练的随机网络作参照。网络的输出不能用来衡量预测效果。</p>}
      {current && (
        <p className="context">
          基于连续 {current.cycles} 条记录的完整窗口提取预测头之前的特征，使用已确认的权重版本{" "}
          {current.digest.slice(0, 12)}。
        </p>
      )}
      <p className="context">
        模型特征提取需要 NVIDIA 显卡。可用来源为能够重建循环编码器的原生网络权重。ONNX 推理图不含通用的中间特征接口。
      </p>
    </>
  )
}

type Numeric = "stride" | "limit" | "coverage" | "points" | "pool" | "pca" | "perplexity" | "seed"
const families = ["倍率(C-rate)", "容量(归一化)", "电压曲线形状", "电压统计", "温度", "充放电时长", "内阻", "其他"]

export function Parameters({ spec, onChange }: Props) {
  const id = useId()
  const model = spec.space === "model"
  function number(field: Numeric, label: string, max: number, min = 1, step = 1) {
    return (
      <label htmlFor={`${id}-${field}`}>
        {label}
        <InputNumber
          id={`${id}-${field}`}
          aria-label={label}
          min={min}
          max={max}
          step={step}
          precision={step === 1 ? 0 : 2}
          value={spec[field]}
          onChange={(n) => {
            if (n !== null) onChange({ [field]: n })
          }}
        />
      </label>
    )
  }
  return (
    <>
      <div className="study-fields">
        <label htmlFor={`${id}-level`}>
          分析粒度
          <Select
            id={`${id}-level`}
            aria-label="分析粒度"
            value={spec.level}
            onChange={(level) => onChange({ level })}
            options={[
              { value: "cell", label: model ? "电池级 · 窗口均值" : "电池级 · 每块中位数" },
              { value: "cycle", label: model ? "窗口级" : "循环级" },
            ]}
          />
        </label>
        {number("stride", model ? "窗口步长" : "循环步长", 100)}
        {number("limit", model ? "每块最多窗口" : "每块最多循环", 10000, 0)}
        {!model && number("coverage", "最低覆盖率", 1, 0, 0.05)}
        {model && (
          <label htmlFor={`${id}-method`}>
            降维方法
            <Select
              id={`${id}-method`}
              aria-label="降维方法"
              value={spec.method}
              onChange={(method) => onChange({ method })}
              options={[
                { value: "pca", label: "PCA" },
                { value: "tsne", label: "t-SNE" },
              ]}
            />
          </label>
        )}
      </div>
      <p className="context">
        先按步长取样，再按上限均匀抽取。上限 0 表示保留全部。
        {!model && "最低覆盖率按每个分组分别检查，缺测值不参与分布统计。"}
      </p>
      <details className="study-tuning">
        <summary>特征选择和投影参数</summary>
        {!model && (
          <div className="study-row">
            <span>特征分组</span>
            <Select
              className="study-family"
              aria-label="特征分组"
              mode="multiple"
              value={spec.groups ?? []}
              options={families.map((value) => ({ value, label: value }))}
              allowClear
              placeholder="全部分组"
              onChange={(groups) => onChange({ groups })}
            />
          </div>
        )}
        {!model && !!spec.exclude?.length && (
          <p>
            排除 {spec.exclude.length} 个特征{" "}
            <button type="button" className="link" onClick={() => onChange({ exclude: [] })}>
              恢复全部
            </button>
          </p>
        )}
        <div className="study-fields">
          {number("seed", "随机种子", 2147483647, 0)}
          {number("points", "每组最多展示", 10000)}
          {!model && (
            <label htmlFor={`${id}-fit`}>
              PCA 拟合范围
              <Select
                id={`${id}-fit`}
                aria-label="PCA 拟合范围"
                value={spec.fit ?? "all"}
                onChange={(fit) => onChange({ fit })}
                options={[
                  { value: "all", label: "全部电池" },
                  { value: "source", label: "仅源域" },
                ]}
              />
            </label>
          )}
          {model && number("pool", "池化维度", 4096, 0)}
          {model && number("pca", "PCA 维度", 256, 2)}
          {model && spec.method === "tsne" && number("perplexity", "t-SNE 困惑度", 100)}
        </div>
        {model && (
          <p className="context">
            池化维度可设为 0 保留原始特征。选择可整除原始维度的数值时，按段取均值。t-SNE 前以 PCA 预降维。
          </p>
        )}
        <p className="context">二维图合计最多展示 6,000 个样本，统计计算仍使用全部有效数据。</p>
      </details>
    </>
  )
}
