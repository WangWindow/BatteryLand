import { Empty, Segmented } from "antd"
import { useState } from "react"
import { methodName } from "../../../contracts/compute/transfer"
import { deviceName, gpuName } from "../../../contracts/http/devices"
import type { RunDetail, RunReport } from "../../../contracts/http/runs"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { decimal } from "../../ui/format"
import { ArtifactTree } from "./ArtifactTree"
import { RunArchive } from "./RunArchive"

const ConfigEditor = feature(() => import("../../editor/ConfigEditor"))

export function Configuration({ run, peers, dark }: { run: RunDetail; peers: RunReport[]; dark: boolean }) {
  const [choice, setChoice] = useState("")
  const other = peers.find((r) => r.id === choice) ?? peers[0]
  return (
    <>
      {peers.length > 1 && (
        <div className="run-row">
          <span>对照配置</span>
          <Segmented
            aria-label="对照配置"
            value={other?.id}
            options={peers.map((r) => ({ label: `R${r.number}`, value: r.id }))}
            onChange={setChoice}
          />
        </div>
      )}
      <p className="fine-print">
        {other
          ? `对照 R${other.number} 与当前 R${run.number} 的提交配置。红色为对照内容，绿色为当前内容。`
          : "当前显示提交时的只读配置。可基于此版本新建实验。"}
      </p>
      {run.trial && (
        <p className="fine-print">
          本组共用同一份迁移计划。当前执行{methodName[run.trial.method]}，训练电芯 {run.trial.trainCount} 块。
          {run.trial.seed != null && `种子 ${run.trial.seed}。`}
          {other?.trial && `对照执行${methodName[other.trial.method]}，训练电芯 ${other.trial.trainCount} 块。`}
          {other?.trial?.seed != null && `对照种子 ${other.trial.seed}。`}具体成员和权重见 context.json。
        </p>
      )}
      <AsyncView label="运行配置">
        <ConfigEditor dark={dark} text={run.yaml} original={other?.yaml} />
      </AsyncView>
    </>
  )
}

export function Artifacts({ run, dark }: { run: RunDetail; dark: boolean }) {
  const { versions, application, model, features, threads, gpu } = run.environment
  return (
    <>
      {run.state === "succeeded" && <RunArchive run={run} />}
      <dl className="metadata">
        <dt>运行环境</dt>
        <dd>
          BatteryLand {application}
          {run.environment.buildId && ` (${run.environment.buildId})`} ·{" "}
          {gpu ? gpuName(gpu) : gpu === null ? "CPU" : deviceName(run.config.device)} · CPU {threads} 线程
          {run.environment.pythonEnvironment && ` · 环境 ${run.environment.pythonEnvironment}`}
          {gpu && versions?.cuda && ` · CUDA ${versions.cuda}`}
          {versions &&
            ` · Python ${versions.python} · ${run.config.model === "ONNX" ? `ONNX Runtime ${versions.onnxruntime}` : `PyTorch ${versions.torch}`} · NumPy ${versions.numpy}`}
          {!!run.clients.length && versions?.flower && ` · Flower ${versions.flower}`}
        </dd>
        <dt>模型</dt>
        <dd>
          {run.config.model} · <code>{model}</code>
        </dd>
        <dt>预处理</dt>
        <dd>
          {features} · {run.config.early_cycles} × 3 × {run.config.points_per_cycle}
        </dd>
        {run.config.model !== "ONNX" && (
          <>
            <dt>标签变换</dt>
            <dd>
              {run.trial && run.trial.method !== "scratch" ? "源域" : "训练"}均值 {decimal(run.mean)} · 尺度{" "}
              {decimal(run.scale)}
            </dd>
          </>
        )}
        {run.estimates.length > 0 && (
          <>
            <dt>评估标识</dt>
            <dd>
              <code>{run.testKey}</code>
            </dd>
          </>
        )}
      </dl>
      {run.artifacts.length ? (
        <ArtifactTree key={run.id} run={run} dark={dark} />
      ) : (
        <Empty description="本次运行还没有已归档的产物" />
      )}
    </>
  )
}
