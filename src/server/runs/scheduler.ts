import type { Database } from "bun:sqlite"
import { mkdir, realpath, rm } from "node:fs/promises"
import { join } from "node:path"
import { aggregation, isFederated } from "../../contracts/compute/federation"
import { metricLabel, primaryMetric } from "../../contracts/compute/metrics"
import { methodName } from "../../contracts/compute/transfer"
import { deviceName, gpuName } from "../../contracts/http/devices"
import type { Purpose } from "../../contracts/http/environments"
import type { ExperimentConfig, Submission } from "../../contracts/http/experiments"
import { evaluationLabel, isOnnx } from "../../contracts/http/experiments"
import type { ExportOptions } from "../../contracts/http/models"
import { onlyPredicts, type RunDetail, type RunEnvironment, type RunState } from "../../contracts/http/runs"
import type { Task } from "../../contracts/http/system"
import type { AnalyzeDomains, ControlRequest } from "../../contracts/http/transfer"
import type { Config } from "../config"
import type { Signals } from "../data/signals"
import type { EnvironmentManager } from "../environments/manager"
import { UserError } from "../errors"
import { type Plan, restorePlan } from "../experiments/plan"
import type { SystemLog } from "../logs"
import { getModel, updateModel } from "../models/catalog"
import { stageGraph } from "../models/evaluation"
import { ModelLibrary } from "../models/library"
import type { DeviceInventory } from "../runtime/devices"
import type { ComputeEnvironment } from "../runtime/environments"
import { runDirectory } from "../storage/artifacts"
import { FeatureCache } from "../storage/features"
import { JobFiles } from "../storage/jobs"
import { Studies } from "../studies/manager"
import { Diagnostics, getAnalysis } from "./diagnostics"
import {
  dataRoots,
  finishExperiment,
  prepareExperiment,
  recordEpoch,
  runExperiment,
  stageComponents,
  stagePretrain,
  weightReference,
} from "./platform"
import { type Active, ComputeQueue } from "./queue"
import { detail, enqueue, enqueueControl, runSummary, seriesEntries, transition } from "./records"

interface Job {
  id: string
  number: number
  state: RunState
}
const pending = "SELECT id,number,state FROM runs WHERE finished_at IS NULL"
const interruptedMessage = "服务退出时任务未完成。主实验可点击“用此配置新建”，迁移对照可在微调结果中重试。"

/** SQLite owns all queue state. One job owns input preparation and its assigned device until cleanup. */
export class Scheduler {
  private readonly diagnostics: Diagnostics
  private readonly models: ModelLibrary
  private readonly env: ComputeEnvironment
  private readonly cache: FeatureCache
  readonly devices: DeviceInventory
  private readonly root: string
  readonly queue: ComputeQueue
  readonly studies: Studies
  private readonly jobs: JobFiles

  constructor(
    private readonly config: Config,
    private readonly db: Database,
    private readonly logs: SystemLog,
    private readonly signals: Signals,
    environments: EnvironmentManager,
  ) {
    this.jobs = new JobFiles(config.workDir, logs)
    this.diagnostics = new Diagnostics(db, config.dataDir, logs, this.jobs)
    this.models = new ModelLibrary(db, config.dataDir, config.computeDir, logs)
    this.root = join(config.dataDir, "runs")
    this.env = environments.training
    this.cache = new FeatureCache(config.workDir)
    this.devices = environments.devices
    this.queue = new ComputeQueue(
      db,
      logs,
      this.devices,
      (job, active) => this.process(job, active),
      () => this.signals.previewing,
    )
    this.studies = new Studies(db, config, this.jobs, this.queue, logs, environments.reader, this.env)
  }

  clearFeatures() {
    return this.signals.clearCache(this.cache)
  }

  /** Queued tasks retain the interpreter selected at submission. */
  guardEnvironments(uses: Purpose[]) {
    const pending = this.db
      .query<Pick<Task, "kind" | "device">, []>(
        "SELECT DISTINCT kind,device FROM scheduled_tasks WHERE finishedAt IS NULL",
      )
      .all()
    if (
      // 分析索引只用读取环境；研究还用训练环境提取模型特征；其余任务都在训练环境里运行
      pending.some((task) =>
        task.kind === "study" ? uses.includes("reader") || uses.includes("training") : uses.includes("training"),
      )
    )
      throw new UserError("任务正在使用此 Python 环境，请等待相关任务结束或先取消排队。", 409)
  }

  async trainingStatus(prepare = false) {
    if (prepare) {
      await this.devices.requireGpu()
      await this.env.prepare(undefined, true)
    }
    return {
      ...this.env.status(),
      ...(await this.cache.status()),
      ...(await this.devices.details()),
      parallelism: this.queue.parallelism,
    }
  }

  status() {
    return this.env.status()
  }

  async open() {
    await this.jobs.open(this.db)
    await this.models.open()
    this.diagnostics.interrupt()
    this.studies.interrupt()
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    if ((await realpath(this.root)) !== this.root) throw new Error("请检查运行目录的位置，禁止链接到其他路径。")
    // 保留实验目录，重启时不自动恢复计算。
    for (const job of this.db.query<Job, []>(pending).all()) {
      transition(this.db, job.id, "interrupted", interruptedMessage)
      await this.cleanup(job)
    }
  }

  private requireOpen(env = this.env) {
    this.queue.requireOpen()
    env.requireSelected()
  }
  async analyzeDomains(input: AnalyzeDomains) {
    await this.devices.requireGpu()
    this.requireOpen()
    // 排队记录写入之后再唤醒队列
    const report = await this.diagnostics.submit(input)
    this.queue.wake()
    return report
  }
  cancelDiagnosis(id: string) {
    const job = getAnalysis(this.db, id)
    if (this.queue.running(id)) this.queue.cancel(id)
    else if (job.state === "queued") this.diagnostics.cancel(id)
    return getAnalysis(this.db, id)
  }
  async exportModel(source: string, options: ExportOptions) {
    this.queue.requireOpen()
    // 模型库先读取实验目录再写入排队记录，等它写完再唤醒队列
    const model = await this.models.export(source, options, async (precision) => {
      await this.env.prepare()
      this.env.requirePackages(precision)
      this.requireOpen()
    })
    this.queue.wake()
    return model
  }
  async cancelModel(id: string) {
    const asset = getModel(this.db, id)
    if (asset.finishedAt !== null) return asset
    this.logs.write("compute", "warn", `已请求取消导出「${asset.displayName}」。`, {
      action: "stop",
      target: asset.name,
    })
    if (this.queue.running(id)) {
      this.queue.cancel(id)
    } else if (asset.state === "queued") {
      updateModel(this.db, id, "cancelled", "已取消排队。")
      await this.models.cleanup(id)
    }
    return getModel(this.db, id)
  }
  private async preflight(config: ExperimentConfig, signal?: AbortSignal) {
    const cpu = isOnnx(config) && config.device === "cpu"
    await this.env.prepare(signal, false, cpu)
    this.env.requirePackages()
    if (isOnnx(config)) this.env.requireOnnx(cpu)
    if (isFederated(config)) this.env.requireFlower()
    this.queue.requireOpen()
    return this.env.requireSelected().name
  }

  async submit(experiment: string, request: Submission) {
    const devices = await this.devices.status()
    this.queue.requireOpen()
    const { run, newRun } = await enqueue(
      this.db,
      this.config,
      devices,
      experiment,
      request,
      (config) => this.preflight(config),
      this.config.dataDir,
    )
    if (newRun)
      this.logs.write(
        "compute",
        "info",
        `实验「${run.name}」 已排队，${run.config.model} · ${deviceName(run.config.device)}。`,
        { action: "start", target: run.name },
      )
    this.queue.wake()
    return run
  }
  async addControl(id: string, input: ControlRequest) {
    const devices = await this.devices.status()
    const { run, newRun } = await enqueueControl(this.db, this.config, devices, id, input, (config) =>
      this.preflight(config),
    )
    if (newRun) this.logs.write("compute", "info", `对照「${run.name}」已排队。`, { action: "start", target: run.name })
    this.queue.wake()
    return run
  }
  cancel(id: string) {
    const run = runSummary(this.db, id)
    if (run.finishedAt !== null || run.state === "stopping") return run
    if (run.state === "queued") transition(this.db, id, "cancelled", "已取消排队。")
    else if (this.queue.running(id)) {
      transition(this.db, id, "stopping", "正在停止计算，等待进程退出。")
      this.queue.cancel(id)
    } else throw new UserError("任务正在切换状态，请刷新后重试。", 409)
    this.logs.write("compute", "info", `已请求取消实验「${run.name}」。`, { action: "stop", target: run.name })
    return runSummary(this.db, id)
  }

  async cancelSeries(id: string) {
    for (const job of await seriesEntries(this.db, this.config.dataDir, id)) {
      if (job.state === "queued" || this.queue.running(job.id)) this.cancel(job.id)
    }
    return seriesEntries(this.db, this.config.dataDir, id)
  }
  async close() {
    const draining = this.queue.close()
    this.env.close()
    await draining
    await this.models.interruptPending()
    await this.diagnostics.interrupt()
    this.studies.interrupt()
    for (const job of this.db.query<Job, []>(pending).all()) {
      if (job.state === "queued") transition(this.db, job.id, "interrupted", interruptedMessage)
    }
  }

  private async cleanup(job: Pick<Job, "id">) {
    const dir = runDirectory(this.config.dataDir, job.id)
    try {
      await rm(join(dir, "tmp"), { recursive: true, force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        this.logs.write("compute", "warn", "运行目录的临时文件未能清理，请检查存储。")
    }
  }

  private async process(job: Task, active: Active) {
    try {
      await this.compute(job, active)
    } finally {
      await this.jobs.discard(job.id)
    }
  }

  private async compute(job: Task, active: Active) {
    const { signal } = active.stop
    if (job.kind === "study") return this.studies.process(job.id, active)
    if (job.kind === "diagnose")
      return this.diagnostics.process(job.id, this.env, this.signals, this.cache, signal, active.card?.uuid)
    if (job.kind === "model") return this.models.process(job.id, this.env, signal)
    try {
      await this.execute(job.id, active)
      this.logs.write("compute", "info", `实验「${job.name}」 已完成计算和归档。`)
    } catch (error) {
      if (signal.aborted) {
        const cancelled = signal.reason?.message === "cancelled"
        transition(
          this.db,
          job.id,
          cancelled ? "cancelled" : "interrupted",
          cancelled ? "运行已停止。" : interruptedMessage,
        )
        this.logs.write("compute", "warn", `实验「${job.name}」 已停止。`)
      } else {
        const message =
          error instanceof UserError
            ? error.message
            : ["EDQUOT", "ENOSPC"].includes((error as NodeJS.ErrnoException).code ?? "")
              ? "计算目录或持久目录空间不足，请检查磁盘。"
              : "计算失败，请检查计算环境、运行目录和服务终端。"
        if (!(error instanceof UserError)) console.error(error)
        transition(this.db, job.id, "failed", message)
        this.logs.write("compute", "error", `实验「${job.name}」 失败，详见实验日志。`)
      }
    } finally {
      await this.cleanup(job)
    }
  }

  /** 实验交给 deeplatform：运行目录就是它的实验目录，电芯由平台按文件名从数据源读取。 */
  private async execute(id: string, active: Active) {
    transition(this.db, id, "preparing", "正在核对数据划分和输入权重。")
    const dir = runDirectory(this.config.dataDir, id)
    await mkdir(dir, { mode: 0o700 })
    const run = await detail(this.db, id, { dir })
    const plan = await restorePlan(this.db, this.config.dataDir, run)
    const reference = weightReference(run.config, run.trial)
    if (reference && reference.file !== "checkpoint")
      throw new UserError("此权重来自接入平台之前的运行，不能再用于评估或微调。", 422)
    await this.experiment(id, run, plan, active, dir, reference)
  }

  /**
   * 实验交给 deeplatform，运行目录就是它的实验目录。
   */
  private async experiment(
    id: string,
    run: RunDetail,
    plan: Plan,
    active: Active,
    dir: string,
    reference: ReturnType<typeof weightReference>,
  ) {
    const { signal } = active.stop
    const { card } = active
    const predicting = onlyPredicts(run)
    // 调度器为实验选择显卡，进程只看见这张卡。
    const cpu = isOnnx(run.config) && run.config.device === "cpu"
    if (!card && !cpu) throw new UserError("指定的 NVIDIA 显卡当前不可见，请检查显卡和驱动。", 409)
    await this.preflight(run.config, signal)
    const federation = isFederated(run.config)
    signal.throwIfAborted()
    await this.signals.verifyLabels(plan.cells, signal)
    transition(this.db, id, "preparing", `正在为 deeplatform 准备 ${plan.cells.length} 块电芯的划分和寿命标签。`)
    // 已有权重复制到本次运行目录，平台的任务从 pretrain/ 读取
    const pretrain = plan.graph
      ? await stageGraph(plan.graph, dir, signal)
      : reference && (await stagePretrain(this.db, this.config.dataDir, reference, dir, signal))
    await prepareExperiment(dir, run, plan, dataRoots(this.db, plan.cells), {
      device: cpu ? "cpu" : "cuda:0",
      workers: federation || plan.graph ? 0 : await this.queue.loaderWorkers(),
      createWorkDir: () => this.jobs.create(id),
      ...(pretrain ? { pretrain } : {}),
    })
    // 上传的组件由平台在启动时注册
    const components = await stageComponents(
      this.db,
      dir,
      run.config.extensions,
      federation ? this.config.computeDir : undefined,
    )
    signal.throwIfAborted()
    const environment: RunEnvironment = {
      ...run.environment,
      versions: this.env.status().versions,
      gpu: card?.info ?? null,
      engine: "deeplatform",
    }
    this.db.run("UPDATE runs SET environment=? WHERE id=?", [JSON.stringify(environment), id])
    const target = card ? gpuName(card.info) : "CPU"
    transition(this.db, id, "preparing", `输入准备完成，正在 ${target} 上启动 deeplatform。`)
    if (predicting)
      transition(
        this.db,
        id,
        "evaluating",
        run.trial?.method === "direct"
          ? "正在用源模型直接预测目标域测试电芯。"
          : `正在用${plan.graph ? " ONNX 模型" : "训练权重"}预测${evaluationLabel(run.config)}电芯。`,
      )
    const monitor = primaryMetric(run.config)
    const last = !run.counts.validation || ("components" in run.config && run.config.components?.saveStoppingCheckpoint)
    const selection = last ? "保留末轮权重。" : monitor ? `验证指标 ${metricLabel(monitor)}。` : ""
    // 分阶段微调的每个阶段从第 1 轮重新计数，运行记录使用连续的轮次
    let count = 0
    await runExperiment(
      this.env,
      dir,
      card?.uuid ?? "",
      signal,
      (metrics) => {
        count++
        recordEpoch(this.db, id, metrics, count, run.config.metrics)
      },
      predicting
        ? async () => {}
        : async () => {
            const trial = run.trial
              ? `${methodName[run.trial.method]} · ${run.trial.trainCount} 块目标域训练电芯，`
              : ""
            const action = federation
              ? `${aggregation(run.config)} · ${run.clients.length} 个客户端。`
              : `${trial}开始训练。`
            transition(this.db, id, "training", `${action}${selection}`)
          },
      components,
    )
    signal.throwIfAborted()
    await finishExperiment(this.db, id, dir, plan, predicting)
  }
}
