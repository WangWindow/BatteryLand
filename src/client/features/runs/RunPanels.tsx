import { Empty, Segmented } from "antd"
import { useState } from "react"
import { deviceName, gpuName } from "../../../contracts/http/devices"
import { isOnnx, modelLabel } from "../../../contracts/http/experiments"
import type { RunDetail, RunReport } from "../../../contracts/http/runs"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { decimal, inputShape } from "../../ui/format"
import { TechnicalValue } from "../../ui/TechnicalValue"
import { ArtifactTree } from "./ArtifactTree"
import { comparisonLabel, runTitle } from "./queries"
import { RunArchive } from "./RunArchive"

const ConfigEditor = feature(() => import("../../editor/ConfigEditor"))

export function Configuration({
  run,
  peers,
  dark,
  display,
}: {
  run: RunDetail
  peers: RunReport[]
  dark: boolean
  display: (yaml: string) => string
}) {
  const [choice, setChoice] = useState("")
  const group = [run, ...peers]
  const other = peers.find((r) => r.id === choice) ?? peers[0]
  return (
    <>
      {peers.length > 1 && (
        <div className="run-row">
          <span>对照配置</span>
          <Segmented
            aria-label="对照配置"
            value={other?.id}
            options={peers.map((r) => ({ label: comparisonLabel(r, group), value: r.id }))}
            onChange={setChoice}
          />
        </div>
      )}
      <p className="fine-print">
        {other
          ? `对比「${comparisonLabel(other, group)}」和「${comparisonLabel(run, group)}」的提交配置。红色为对照内容，绿色为当前内容。`
          : "当前显示提交时的只读配置。可基于此版本新建实验。"}
      </p>
      {run.trial && (
        <p className="fine-print">
          {other?.trial?.series === run.trial.series && "两项任务共用同一份迁移配置。"}
          当前执行{runTitle(run)}。{other?.trial && `对照执行${runTitle(other)}。`}
          具体成员和权重见 context.json。
        </p>
      )}
      <AsyncView label="运行配置">
        <ConfigEditor dark={dark} text={display(run.yaml)} original={other && display(other.yaml)} />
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
            ` · Python ${versions.python} · ${isOnnx(run.config) ? `ONNX Runtime ${versions.onnxruntime}` : `PyTorch ${versions.torch}`} · NumPy ${versions.numpy}`}
          {!!run.clients.length && versions?.flower && ` · Flower ${versions.flower}`}
        </dd>
        <dt>模型</dt>
        <dd>
          {modelLabel(run.config)} · <TechnicalValue value={model} />
        </dd>
        {run.inference && (
          <>
            <dt>单次推理</dt>
            <dd>
              中位数 {run.inference.medianMs.toFixed(3)} ms · P95 {run.inference.p95Ms.toFixed(3)} ms · 预热{" "}
              {run.inference.warmup} 次 · 实测 {run.inference.samples} 次，不含文件读取和预处理
            </dd>
          </>
        )}
        <dt>预处理</dt>
        <dd>
          {run.config.platform?.factory.type ?? features} · {inputShape(run.config)}
          {run.config.platform?.factory.channels?.length
            ? ` · ${run.config.platform.factory.channels.join(" / ")}`
            : null}
        </dd>
        {!isOnnx(run.config) && (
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
              <TechnicalValue value={run.testKey} />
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
