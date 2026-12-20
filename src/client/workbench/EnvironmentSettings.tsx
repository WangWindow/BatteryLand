import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { App, Button, Spin } from "antd"
import type { CacheCleanup } from "../../contracts/http/signals"
import { environmentQuery, type Purpose, preparationMessage, usePrepareEnvironment } from "../api/environment"
import { request } from "../api/http"
import { Assignment, InterpreterPath } from "../features/environments/EnvironmentTools"
import { active, useCatalog } from "../features/environments/queries"
import { count, dateTime, size } from "../ui/format"
import { openSettings } from "./settingsLocation"

const modes = { external: "已有解释器", managed: "工作台创建", unavailable: "未关联解释器" }
const states = { idle: "尚未检查", preparing: "正在检查", ready: "已就绪", failed: "检查失败" }

function ClearCache({ reader, bytes }: { reader: boolean; bytes: number }) {
  const { modal, message } = App.useApp()
  const cache = useQueryClient()
  const label = reader ? "信号" : "特征"
  const clear = useMutation({
    mutationFn: () => request<CacheCleanup>(reader ? "compute/cache" : "training/cache", { method: "DELETE" }),
    onSuccess: ({ removed, bytes, skipped }) => {
      const summary = `已清理 ${count(removed)} 份${label}缓存（${size(bytes)}）。`
      if (skipped) message.info(`${summary}跳过 ${skipped} 份正在读取的缓存。`)
      else message.success(summary)
    },
    onError: (error) => void message.error(error.message),
    onSettled: () => cache.invalidateQueries({ queryKey: [reader ? "reader" : "training"] }),
  })
  return (
    <Button
      type="link"
      size="small"
      loading={clear.isPending}
      onClick={() =>
        modal.confirm({
          title: `清理${label}缓存？`,
          content: (
            <>
              当前约占 {size(bytes)}。原始数据、数据集、质量报告、运行结果和权重都会保留。
              {reader
                ? "正在读取的缓存会跳过。已打开的曲线需要加载新采样点时，可以重新读取原文件。"
                : "下次实验会按需重新提取特征。"}
            </>
          ),
          okText: "清理缓存",
          cancelText: "取消",
          onOk: () => clear.mutateAsync(),
        })
      }
    >
      清理{label}缓存
    </Button>
  )
}

export function EnvironmentSettings({ purpose }: { purpose: Purpose }) {
  const { data, error, refetch } = useQuery(environmentQuery(purpose))
  const prepare = usePrepareEnvironment(purpose)
  const catalog = useCatalog()
  if (!data || error)
    return error ? (
      <p className="negative">
        {error.message}{" "}
        <button type="button" className="link" onClick={() => void refetch()}>
          重试
        </button>
      </p>
    ) : (
      <Spin size="small" />
    )

  const { mode, state, versions } = data
  const reader = "workerActive" in data
  const training = "accelerator" in data
  const noGpu = training && !data.gpus.length
  const label = reader ? "读取" : training ? "训练" : "推理"
  const failure = data.failure ?? (state === "idle" ? prepare.error?.message : null)
  return (
    <div className="settings-columns">
      <section>
        <h2>关联解释器</h2>
        {catalog.data ? (
          <Assignment key={data.interpreter} purpose={purpose} catalog={catalog.data} missing={data.missing} />
        ) : catalog.error ? (
          <p className="negative">{catalog.error.message}</p>
        ) : (
          <Spin size="small" />
        )}
      </section>
      <section>
        <h2>运行状态</h2>
        <dl className="metadata">
          <dt>{label}环境</dt>
          <dd>
            {modes[mode]}
            {mode !== "unavailable" && (noGpu ? " · 缺少可用的 NVIDIA 显卡" : ` · ${states[state]}`)}
          </dd>
          {data.interpreter && (
            <>
              <dt>Python 解释器</dt>
              <dd>
                <InterpreterPath path={data.interpreter} />
              </dd>
              <dt>上次成功检查</dt>
              <dd>{data.checkedAt ? dateTime(data.checkedAt) : "当前服务尚未检查"}</dd>
            </>
          )}
          {versions && (
            <>
              <dt>计算库</dt>
              <dd>
                Python {versions.python} ·{" "}
                {reader
                  ? `Polars ${versions.polars} · NumPy ${versions.numpy}`
                  : training
                    ? `PyTorch ${versions.torch}${versions.flower ? ` · Flower ${versions.flower}` : ""}`
                    : `ONNX ${versions.onnx} · ONNX Runtime ${versions.onnxruntime}`}
              </dd>
            </>
          )}
          {reader ? (
            <>
              <dt>读取进程</dt>
              <dd>{data.workerActive ? "运行中" : "未驻留"}</dd>
            </>
          ) : training ? (
            <>
              <dt>计算资源</dt>
              <dd>每个任务 2 个 CPU 线程 · CUDA {versions?.cuda ?? "版 PyTorch"}</dd>
              <dt>可用显卡</dt>
              <dd>
                {count(data.gpus.length)} 张 NVIDIA 显卡 ·{" "}
                <button className="link" type="button" onClick={() => openSettings("system")}>
                  查看系统资源
                </button>
              </dd>
              {data.issue && (
                <>
                  <dt>GPU</dt>
                  <dd className="caution">{data.issue}</dd>
                </>
              )}
            </>
          ) : null}
          {"cacheBytes" in data && (
            <>
              <dt>{reader ? "信号" : "特征"}缓存</dt>
              <dd>
                {size(data.cacheBytes)} / {size(data.cacheLimit)} · {count(data.cacheEntries)}
                {"cacheEntryLimit" in data && ` / ${count(data.cacheEntryLimit)}`} 份
                {data.cacheEntries > 0 && <ClearCache reader={reader} bytes={data.cacheBytes} />}
              </dd>
            </>
          )}
        </dl>
        {data.installed && (
          <Button
            disabled={
              noGpu ||
              (active(catalog.data?.operation) &&
                catalog.data?.operation?.environment === catalog.data?.selected[purpose])
            }
            onClick={() => prepare.mutate()}
            loading={prepare.isPending || state === "preparing"}
          >
            {state === "idle" ? "检查环境" : "重新检查环境"}
          </Button>
        )}
        {state === "preparing" && (
          <p className="fine-print" role="status">
            {preparationMessage(data)}
          </p>
        )}
        {failure && <p className="negative">{failure}</p>}
        {data.windows && !reader && !noGpu && state !== "ready" && (
          <p className="fine-print">
            Windows 需要 Visual C++ x64 运行库。离线使用前请在此检查环境，缺少运行库时可查看
            <a
              href="https://learn.microsoft.com/zh-cn/cpp/windows/latest-supported-vc-redist"
              target="_blank"
              rel="noreferrer"
            >
              微软安装说明
            </a>
            。
          </p>
        )}
        {noGpu ? (
          <p className="fine-print">
            当前无法使用 NVIDIA 显卡。实验仍可在配置中用 cpu 运行，电芯曲线和分析索引不受影响。
          </p>
        ) : (
          <p className="fine-print">
            {state === "ready" && "环境已通过检查，可在本机离线复用。"}
            {training && "指定的显卡被占用时，任务会排队等待。"}
            {reader
              ? "信号读取进程空闲一分钟后释放。"
              : training
                ? "相同电芯和特征配置可复用计算结果。"
                : "使用 ONNX Runtime 的 CPU 执行提供程序。"}
            {(reader || training) && "缓存到达上限时优先回收最久未用的内容。"}
          </p>
        )}
      </section>
    </div>
  )
}
