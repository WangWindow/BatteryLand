import { type QueryClient, useQueries, useQuery, useQueryClient } from "@tanstack/react-query"
import { App, Button, Spin } from "antd"
import { Download, RefreshCw } from "lucide-react"
import type { Library } from "../../contracts/http/data"
import type { Activity } from "../../contracts/http/system"
import { activityQuery } from "../api/activity"
import { environmentQuery, type Purpose } from "../api/environment"
import { saveCopy } from "../editor/documents"
import { size } from "../ui/format"
import { TechnicalValue } from "../ui/TechnicalValue"

const distributions = {
  source: "源码启动",
  standalone: "独立发行版",
}

// Allowlist fields so that paths, instance identifiers, job names and free-text errors stay on this host.
function snapshot({ version, buildId, distribution, windows }: Library, status: Activity, cache: QueryClient) {
  function environment(purpose: Purpose) {
    const key = environmentQuery(purpose).queryKey
    const query = cache.getQueryState(key)
    const data = cache.getQueryData(key)
    if (!data || query?.status !== "success") return null
    const { mode, state, phase, versions } = data
    return { mode, state, phase, versions }
  }
  const { at, logicalCpus, total, available, serverRss, sharedVolume, disk, workDisk, accelerator, gpus, parallelism } =
    status
  return {
    version,
    buildId,
    distribution,
    platform: windows ? "windows" : "linux",
    observedAt: new Date(at).toISOString(),
    logicalCpus,
    memory: { totalBytes: total, availableBytes: available, serviceBytes: serverRss },
    storage: { sharedVolume, dataFreeBytes: disk, workFreeBytes: sharedVolume ? disk : workDisk },
    accelerator,
    driver: status.driver,
    driverCuda: status.driverCuda,
    gpus,
    parallelism,
    reader: environment("reader"),
    training: environment("training"),
  }
}

function capacity(value: number | null | undefined) {
  if (value == null) return "空间未知"
  return <span className={value < 1024 ** 3 ? "caution" : "context"}>可用 {size(value)}</span>
}

export function StorageSettings({ library }: { library: Library }) {
  return (
    <div className="settings-columns">
      <section>
        <h2>本机服务</h2>
        <dl className="metadata">
          <dt>版本</dt>
          <dd>
            BatteryLand {library.version} · {library.windows ? "Windows" : "Linux"} ·{" "}
            {distributions[library.distribution]}
          </dd>
          <dt>构建标识</dt>
          <dd>
            <TechnicalValue value={library.buildId} label="查看构建信息" />
          </dd>
          <dt>工作台地址</dt>
          <dd>{location.origin}</dd>
          <dt>实例标识</dt>
          <dd>
            <TechnicalValue value={library.instance} label="查看实例标识" />
          </dd>
          <dt>数据源</dt>
          <dd>{library.sources.length} 个已登记目录</dd>
          <dt>系统日志</dt>
          <dd>每段 1 MiB，保留最近 4 段</dd>
        </dl>
        <p className="fine-print">目录索引和文件选择保存在服务器。本机打开的文本不会上传。</p>
      </section>
      <section>
        <h2>目录与空间</h2>
        <Storage library={library} />
      </section>
    </div>
  )
}

function Storage({ library }: { library: Library }) {
  const { message } = App.useApp()
  const queryClient = useQueryClient()
  const states = useQueries({
    queries: (["reader", "training"] as const).map((purpose) => ({
      ...environmentQuery(purpose),
      refetchInterval: false as const,
    })),
  })
  const { data, error, isFetching, refetch } = useQuery({ ...activityQuery, staleTime: 1500 })
  const refresh = (
    <Button size="small" icon={<RefreshCw size={13} />} loading={isFetching} onClick={() => void refetch()}>
      刷新容量
    </Button>
  )
  if (error)
    return (
      <p className="negative">
        {error.message} {refresh}
      </p>
    )
  if (!data) return <Spin size="small" />
  const { dataDir, workDir, sharedVolume, disk, workDisk } = data
  async function download() {
    if (!data) return
    try {
      const body = JSON.stringify(snapshot(library, data, queryClient), null, 2)
      message.success(await saveCopy(`BatteryLand-${library.buildId}-environment.json`, body))
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) message.error("未能保存环境摘要。")
    }
  }
  return (
    <>
      <dl className="metadata">
        <dt>持久目录</dt>
        <dd>
          <code>{dataDir}</code>
          <br />
          数据库、上传文件、运行产物和日志
          <br />
          {capacity(disk)}
        </dd>
        <dt>计算目录</dt>
        <dd>
          {dataDir === workDir ? "与持久目录相同" : <code>{workDir}</code>}
          <br />
          Python 环境、功能关联、依赖缓存和临时文件
          <br />
          {sharedVolume ? <span className="context">与持久目录共用可用空间</span> : capacity(workDisk)}
        </dd>
      </dl>
      <p className="fine-print">清理空间时请保留计算目录下的 environments 和 python 文件夹。</p>
      {refresh}{" "}
      <Button
        size="small"
        disabled={isFetching || states.some((state) => state.isFetching)}
        onClick={download}
        icon={<Download size={13} />}
      >
        导出环境摘要
      </Button>
      <p className="fine-print">摘要仅包含版本、环境状态、设备和资源用量。目录、实验信息和日志内容均不写入文件。</p>
    </>
  )
}
