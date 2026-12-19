import type { Database } from "bun:sqlite"
import { copyFile, mkdir, realpath, rm, unlink } from "node:fs/promises"
import { join } from "node:path"
import { isFederated } from "../../contracts/compute/federation"
import { methodName } from "../../contracts/compute/transfer"
import { deviceName, gpuName } from "../../contracts/http/devices"
import type { Purpose } from "../../contracts/http/environments"
import type { ExperimentConfig, Submission } from "../../contracts/http/experiments"
import { evaluationLabel, isEvaluation } from "../../contracts/http/experiments"
import type { ExportOptions } from "../../contracts/http/models"
import { onlyPredicts, type RunDetail, type RunEnvironment, type RunState } from "../../contracts/http/runs"
import type { Task } from "../../contracts/http/system"
import type { AnalyzeDomains } from "../../contracts/http/transfer"
import type { UploadWeight } from "../../contracts/http/weights"
import type { Config } from "../config"
import type { Signals } from "../data/signals"
import type { EnvironmentManager } from "../environments/manager"
import { UserError } from "../errors"
import { type Plan, restorePlan } from "../experiments/plan"
import type { SystemLog } from "../logs"
import { getModel, updateModel } from "../models/catalog"
import { ModelLibrary } from "../models/library"
import { finishWeight, registeredWeight } from "../models/weightCatalog"
import { WeightLibrary } from "../models/weightLibrary"
import { publish, recoverReport } from "../results/outputs"
import type { DeviceInventory } from "../runtime/devices"
import type { ComputeEnvironment } from "../runtime/environments"
import { runStep } from "../runtime/steps"
import { train } from "../runtime/training"
import { runDirectory } from "../storage/artifacts"
import { FeatureCache } from "../storage/features"
import { JobFiles } from "../storage/jobs"
import { Studies } from "../studies/manager"
import { Diagnostics, getAnalysis } from "./diagnostics"
import { readResult, readScalers } from "./experiment"
import { inputWeights, prepareInputs, writeContext } from "./inputs"
import {
  dataRoots,
  prepareExperiment,
  publishExperiment,
  recordEpoch,
  runExperiment,
  stageComponents,
  stagePretrain,
  weightReference,
} from "./platform"
import { type Active, ComputeQueue } from "./queue"
import { detail, enqueue, recordTraining, runSummary, seriesEntries, transition } from "./records"

interface Job {
  id: string
  number: number
  state: RunState
}
const pending = "SELECT id,number,state FROM runs WHERE finished_at IS NULL"

/** SQLite owns all queue state. One job owns input preparation and its assigned device until cleanup. */
export class Scheduler {
  private readonly diagnostics: Diagnostics
  private readonly models: ModelLibrary
  private readonly env: ComputeEnvironment
  private readonly onnx: ComputeEnvironment
  private readonly cache: FeatureCache
  readonly devices: DeviceInventory
  private readonly root: string
  readonly queue: ComputeQueue
  readonly studies: Studies
  private readonly weights: WeightLibrary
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
    this.weights = new WeightLibrary(db, config.dataDir, logs, this.jobs)
    this.models = new ModelLibrary(db, config.dataDir, logs, this.jobs)
    this.root = join(config.dataDir, "runs")
    this.env = environments.training
    this.onnx = environments.inference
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
      pending.some(
        (task) =>
          (task.kind === "study" && uses.includes("reader")) ||
          (task.device === "cpu" ? task.kind !== "study" && uses.includes("inference") : uses.includes("training")),
      )
    )
      throw new UserError("任务正在使用此 Python 环境，请等待相关任务结束或先取消排队。", 409)
  }

  async prepareInference() {
    const env = this.onnx
    await env.prepare(undefined, true)
    return env.status()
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

  status(model?: ExperimentConfig["model"]) {
    return (model === "ONNX" ? this.onnx : this.env).status()
  }

  async open() {
    await this.jobs.open(this.db)
    await this.models.open()
    await this.weights.open()
    await this.diagnostics.interrupt()
    this.studies.interrupt()
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    if ((await realpath(this.root)) !== this.root) throw new Error("请检查运行目录的位置，禁止链接到其他路径。")
    // Never replay a request to open trusted files after a server restart.
    for (const job of this.db.query<Job, []>(pending).all()) {
      let recovered = false
      if (job.state === "evaluating") {
        try {
          await recoverReport(this.db, job.id, runDirectory(this.config.dataDir, job.id))
          recovered = true
          this.logs.write("compute", "info", `运行 R${job.number} 已核对并恢复归档。`)
        } catch {
          this.logs.write("compute", "warn", `运行 R${job.number} 缺少完整归档。`)
        }
      }
      if (!recovered) transition(this.db, job.id, "interrupted", "上次服务退出时任务未完成，确认数据后可重新提交。")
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
    const report = this.diagnostics.submit(input)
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
    await this.devices.requireGpu()
    this.requireOpen()
    const model = this.models.export(source, options)
    this.queue.wake()
    return model
  }
  async uploadWeight(input: UploadWeight, file: File) {
    await this.devices.requireGpu()
    this.requireOpen()
    const item = await this.weights.upload(input, file)
    this.queue.wake()
    return item
  }
  cancelWeight(id: string) {
    const item = registeredWeight(this.db, id)
    if (this.queue.running(id)) this.queue.cancel(id)
    else if (item.external.state === "queued") finishWeight(this.db, id, "cancelled", "已取消排队。")
    return registeredWeight(this.db, id)
  }
  async uploadModel(name: string, data: ArrayBuffer) {
    this.requireOpen(this.onnx)
    const model = await this.models.upload(name, data)
    this.queue.wake()
    return model
  }
  async cancelModel(id: string) {
    const asset = getModel(this.db, id)
    if (asset.finishedAt !== null) return asset
    if (this.queue.running(id)) {
      this.queue.cancel(id)
    } else if (asset.state === "queued") {
      updateModel(this.db, id, "cancelled", "已取消排队。")
      await this.models.cleanup(id)
    }
    return getModel(this.db, id)
  }
  async submit(experiment: string, request: Submission) {
    const devices = await this.devices.status()
    this.queue.requireOpen()
    const { run, newRun } = enqueue(
      this.db,
      this.config,
      devices,
      experiment,
      request,
      (onnx) => (onnx ? this.onnx : this.env).requireSelected().name,
    )
    if (newRun)
      this.logs.write(
        "compute",
        "info",
        `运行 R${run.number} 已排队，${run.config.model} · ${deviceName(run.config.device)}。`,
        { action: "start", target: run.name },
      )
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
    this.logs.write("compute", "info", `已请求取消运行 R${run.number}。`, { action: "stop", target: `R${run.number}` })
    return runSummary(this.db, id)
  }

  cancelSeries(id: string) {
    for (const job of seriesEntries(this.db, id)) {
      if (job.state === "queued" || this.queue.running(job.id)) this.cancel(job.id)
    }
    return seriesEntries(this.db, id)
  }
  async close() {
    const draining = this.queue.close()
    this.env.close()
    this.onnx.close()
    await draining
    this.weights.interrupt()
    await this.models.interruptPending()
    await this.diagnostics.interrupt()
    this.studies.interrupt()
    for (const job of this.db.query<Job, []>(pending).all()) {
      if (job.state === "queued") transition(this.db, job.id, "interrupted", "服务已停止，队列未自动重放。")
    }
  }

  private async cleanup(job: Pick<Job, "id" | "number">) {
    const dir = runDirectory(this.config.dataDir, job.id)
    try {
      if ((await realpath(dir)) !== dir) return
      await rm(join(dir, "tmp"), { recursive: true, force: true })
      const temporary = ["inputs.f32", "source.npz", "weights.onnx", "predictions.json", "receipt.tmp"]
      const state = this.db.query<{ state: RunState }, [string]>("SELECT state FROM runs WHERE id=?").get(job.id)?.state
      if (state === "cancelled" || state === "interrupted" || state === "failed")
        temporary.push("best.npz", "last.npz", "report.json", "receipt.json")
      for (const name of temporary) {
        await unlink(join(dir, name)).catch((error) => {
          if (error.code !== "ENOENT") throw error
        })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        this.logs.write("compute", "warn", `运行 R${job.number} 的临时输入未能释放，请检查存储。`)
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
    if (job.kind === "weight")
      return this.weights.process(job.id, this.env, signal, active.card?.uuid, active.card?.info.index)
    if (job.kind === "diagnose")
      return this.diagnostics.process(job.id, this.env, this.signals, this.cache, signal, active.card?.uuid)
    if (job.kind === "model") return this.models.process(job.id, this.env, this.onnx, signal, active.card?.uuid)
    try {
      await this.execute(job.id, active)
      this.logs.write("compute", "info", `运行 R${job.number} 已完成计算和归档。`)
    } catch (error) {
      if (signal.aborted) {
        const cancelled = signal.reason?.message === "cancelled"
        transition(
          this.db,
          job.id,
          cancelled ? "cancelled" : "interrupted",
          cancelled ? "运行已停止。" : "服务已停止，确认数据后可重新提交。",
        )
        this.logs.write("compute", "warn", `运行 R${job.number} 已停止。`)
      } else {
        const message =
          error instanceof UserError
            ? error.message
            : ["EDQUOT", "ENOSPC"].includes((error as NodeJS.ErrnoException).code ?? "")
              ? "计算目录或持久目录空间不足，请检查磁盘。"
              : "计算失败，请检查计算环境、运行目录和服务终端。"
        if (!(error instanceof UserError)) console.error(error)
        transition(this.db, job.id, "failed", message)
        this.logs.write("compute", "error", `运行 R${job.number} 失败，详见本次运行记录。`)
      }
    } finally {
      await this.cleanup(job)
    }
  }

  private async execute(id: string, active: Active) {
    const { signal } = active.stop
    transition(this.db, id, "preparing", "正在核对数据划分和输入权重。")
    const dir = runDirectory(this.config.dataDir, id)
    await mkdir(dir, { mode: 0o700 })
    const work = await this.jobs.create(id)
    const run = await detail(this.db, id, { dir })
    const { card } = active
    if (run.config.model !== "ONNX" && !card)
      throw new UserError("指定的 NVIDIA 显卡当前不可见，请检查显卡和驱动。", 409)
    const plan = restorePlan(this.db, run)
    const reference = weightReference(run.config, run.trial)
    // 接入平台之前的 npz 权重暂时仍由工作台自己的计算进程处理
    if (!reference || ["checkpoint", "model.onnx"].includes(reference.file))
      return this.experiment(id, run, plan, active, dir, reference)
    const weights = await inputWeights(this.db, this.config.dataDir, run, plan)
    signal.throwIfAborted()
    if (weights) {
      await Bun.write(join(work, weights.name), weights.file)
      signal.throwIfAborted()
    }
    const env = run.config.model === "ONNX" ? this.onnx : this.env
    if (env.status().state !== "ready") {
      // Reject stale labels before an expensive installation. Recheck when input capture begins.
      await this.signals.verifyLabels(plan.cells, signal)
      transition(
        this.db,
        id,
        "preparing",
        run.config.model === "ONNX" ? "正在检查 ONNX 推理环境。" : "正在检查训练环境。",
      )
      await env.prepare(signal)
      signal.throwIfAborted()
    }
    if (isFederated(run.config)) env.requireExtra("federation")
    transition(
      this.db,
      id,
      "preparing",
      `核对 ${plan.cells.length} 块电芯，提取前 ${run.config.early_cycles} 条循环记录。`,
    )
    const progress = this.db.query("UPDATE runs SET prepared=?,reused=? WHERE id=?")
    await prepareInputs(run.config, plan.cells, work, this.signals, env, this.cache, signal, (done, reused) =>
      progress.run(done, reused, id),
    )
    signal.throwIfAborted()
    const environment = { ...run.environment, versions: env.status().versions, gpu: card?.info ?? null }
    this.db.run("UPDATE runs SET environment=? WHERE id=?", [JSON.stringify(environment), id])
    await stageComponents(this.db, work, run.config.extensions)
    await writeContext(dir, run, run.yaml, plan, environment)
    await copyFile(join(dir, "context.json"), join(work, "context.json"))
    signal.throwIfAborted()
    if (run.config.model === "ONNX") {
      transition(this.db, id, "evaluating", `正在使用已登记的 ONNX 模型预测${evaluationLabel(run.config)}电芯。`)
      await runStep(env, work, "predict", signal)
    } else if (card) {
      const selected = gpuName(card.info)
      transition(this.db, id, "preparing", `输入准备完成，正在 ${selected} 上加载模型。`)
      await train(
        env,
        work,
        isEvaluation(run.config) || run.trial?.method === "direct" ? 0 : run.config.epochs,
        signal,
        (item) => recordTraining(this.db, id, item, run),
        run.counts.validation,
        run.clients.map(({ client, counts }) => ({
          validation: counts.validation,
          labels: plan.cells.filter((c) => c.client === client && c.role === "test").map((c) => c.eol),
        })),
        card.uuid,
        isEvaluation(run.config) ? undefined : run.config.components?.earlyStop,
      )
    }
    signal.throwIfAborted()
    await publish(this.db, id, dir, work, plan, signal)
  }

  /**
   * 实验交给 deeplatform，运行目录就是它的实验目录。
   * 接入平台之前的 npz 权重暂时仍走工作台自己的计算进程。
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
    // 平台可以在 CPU 上运行；其余运行由调度器分配一张显卡，进程内固定是 cuda:0
    const cpu = run.config.device === "cpu"
    if (!card && !cpu) throw new UserError("指定的 NVIDIA 显卡当前不可见，请检查显卡和驱动。", 409)
    if (this.env.status().state !== "ready") await this.env.prepare(signal)
    signal.throwIfAborted()
    await this.signals.verifyLabels(plan.cells, signal)
    transition(this.db, id, "preparing", `正在为 deeplatform 准备 ${plan.cells.length} 块电芯的划分和寿命标签。`)
    // 已有权重复制到本次运行目录，平台的任务从 pretrain/ 读取
    const pretrain = reference && (await stagePretrain(this.db, this.config.dataDir, run, reference, dir, signal))
    await prepareExperiment(dir, run, plan, dataRoots(this.db, plan.cells), {
      device: cpu ? "cpu" : "cuda:0",
      workers: 2,
      ...(pretrain ? { pretrain } : {}),
    })
    // 上传的组件由平台在启动时注册
    const components = await stageComponents(this.db, dir, run.config.extensions)
    signal.throwIfAborted()
    this.db.run("UPDATE runs SET prepared=? WHERE id=?", [plan.cells.length, id])
    const environment: RunEnvironment = {
      ...run.environment,
      versions: this.env.status().versions,
      gpu: card?.info ?? null,
      engine: "deeplatform",
    }
    this.db.run("UPDATE runs SET environment=? WHERE id=?", [JSON.stringify(environment), id])
    // CPU 运行时不占用显卡
    const target = cpu || !card ? "CPU" : gpuName(card.info)
    transition(this.db, id, "preparing", `输入准备完成，正在 ${target} 上启动 deeplatform。`)
    if (predicting)
      transition(
        this.db,
        id,
        "evaluating",
        run.trial?.method === "direct"
          ? "正在用源模型直接预测目标域测试电芯。"
          : `正在用已有权重的 checkpoint 预测${evaluationLabel(run.config)}电芯。`,
      )
    const stopping = "components" in run.config ? run.config.components?.earlyStop : undefined
    const monitor = stopping?.monitor ?? "mae"
    const selection = run.counts.validation ? `按验证集 ${monitor.toUpperCase()} 选优。` : "没有验证组，保留末轮权重。"
    // 分阶段微调的每个阶段从第 1 轮重新计数，运行记录使用连续的轮次
    let count = 0
    let offset = 0
    let stage: string | undefined
    await runExperiment(
      this.env,
      dir,
      card?.uuid ?? "",
      signal,
      (metrics) => {
        if (stage !== undefined && metrics.stage !== stage) offset = count
        stage = metrics.stage
        count++
        recordEpoch(this.db, id, metrics, count)
      },
      predicting
        ? async () => {}
        : async () => {
            const scalers = await readScalers(dir)
            this.db.run("UPDATE runs SET label_mean=?,label_scale=? WHERE id=?", [
              scalers?.mean ?? null,
              scalers?.scale ?? null,
              id,
            ])
            const trial = run.trial
              ? `${methodName[run.trial.method]} · ${run.trial.trainCount} 块目标域训练电芯，`
              : ""
            transition(this.db, id, "training", `${trial}deeplatform 已开始训练，每轮评估验证集和测试集。${selection}`)
          },
      components,
    )
    signal.throwIfAborted()
    const result = await readResult(dir)
    if (predicting) {
      await publishExperiment(this.db, id, dir, plan, signal, true, { epoch: 0, best: null })
      return
    }
    // 平台按验证指标保存最佳模型；没有验证组时 best_result.json 记录的是末轮
    const best = run.counts.validation ? offset + (result?.epoch ?? 0) : null
    const early =
      stopping && count < ("epochs" in run.config ? run.config.epochs : 0) ? "验证指标未继续改善，提前结束。" : ""
    transition(
      this.db,
      id,
      "evaluating",
      !run.counts.test
        ? `训练结束，正在归档权重和每轮指标。${early}`
        : `使用第 ${best ?? count} 轮的权重评估测试电芯。${early}`,
    )
    await publishExperiment(this.db, id, dir, plan, signal, false, { epoch: count, best })
  }
}
