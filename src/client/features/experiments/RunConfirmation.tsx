import { aggregation, isFederated } from "../../../contracts/compute/federation"
import { isTransfer, methodName, transferSeeds } from "../../../contracts/compute/transfer"
import { partitionLabel } from "../../../contracts/http/datasets"
import { deviceName } from "../../../contracts/http/devices"
import {
  type ExperimentConfig,
  isEvaluation,
  isOnnx,
  type Partition,
  type ValidationSummary,
} from "../../../contracts/http/experiments"
import { count, inputShape, predictionLabel } from "../../ui/format"
import { participantCounts } from "./eligibility"

export function submissionTitle(config: ExperimentConfig) {
  if (isFederated(config)) return "提交单机联邦模拟？"
  if (isTransfer(config)) return "确认目标域数据并提交微调？"
  if (isEvaluation(config)) return "确认模型和评估范围？"
  return "确认数据来源并提交训练？"
}

interface Props {
  config: ExperimentConfig
  name: string
  environment: string | null
  partition: Partition
  summary: ValidationSummary
  pins: Record<string, string>
}

function workload(config: ExperimentConfig, summary: ValidationSummary) {
  if (isFederated(config))
    return `${aggregation(config)} · ${summary.clients} 个客户端 · Rounds ${config.epochs} · Local Epochs ${config.local_epochs}`
  if (isEvaluation(config)) return predictionLabel(config)
  if (isTransfer(config) && config.head_epochs) return `LP Epochs ${config.head_epochs} · FT Epochs ${config.epochs}`
  return `Epochs ${config.epochs}`
}

/** The same server plan drives the YAML validation view and the final confirmation. */
export function RunConfirmation({ config, name, environment, partition, summary, pins }: Props) {
  const transfer = isTransfer(config) ? config : undefined
  const warnings = [
    summary.skipped && `${count(summary.skipped)} 块 EOL 不超过观察窗口，已跳过`,
    summary.unlabelled && `${count(summary.unlabelled)} 块无标签，仅预测`,
  ].filter(Boolean)
  return (
    <>
      <p>
        <strong>{name}</strong>
        <br />
        {!isFederated(config) && config.platform?.task && `${config.platform.task} · `}
        {summary.modelLabel} · {deviceName(config.device)}
        {environment && ` · ${environment}`}
      </p>
      <p>
        {!isFederated(config) && (
          <>
            {partitionLabel(partition)}
            <br />
          </>
        )}
        {summary.runs > 1 && "各组去重后 · "}
        {participantCounts(summary)}
        {warnings.length > 0 && (
          <>
            <br />
            <span className="caution">{warnings.join("。")}。</span>
          </>
        )}
      </p>
      <p>
        {isEvaluation(config) ? `每圈 ${config.points_per_cycle} 点` : inputShape(config)}
        {" · "}
        {workload(config, summary)}
      </p>
      {transfer && (
        <p>
          {transfer.target_train_sizes
            ? `每组训练 ${transfer.target_train_sizes.join("、")} 块`
            : "使用全部可用训练电芯"}
          {" · "}Seed {transferSeeds(transfer).join("、")}
          <br />
          {transfer.transfer_strategies.map((s) => methodName[s]).join("、")} · 共 {summary.runs}{" "}
          项微调，对照按需另行启动。
        </p>
      )}
      {Object.keys(pins).length > 0 && (
        <p className="caution">
          以下 Python 组件将以服务器账户权限运行，未经隔离。请先确认信任源码。
          {Object.entries(pins).map(([key, digest]) => (
            <code key={key}>
              <br />
              {key} · {digest.slice(0, 12)}
            </code>
          ))}
        </p>
      )}
      <p className="fine-print">
        请确认 PKL {isOnnx(config) ? "和 ONNX 模型" : isEvaluation(config) || transfer ? "和权重" : "文件"}
        来源可信。提交后配置只读，关闭浏览器不会停止任务。
      </p>
    </>
  )
}
