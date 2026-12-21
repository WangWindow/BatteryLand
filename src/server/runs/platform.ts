import type { Database } from "bun:sqlite"
import { copyFile, mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { isMap, isSeq, parseDocument } from "yaml"
import { defaultTask, taskSpec } from "../../contracts/compute/components/catalog"
import { isFederated } from "../../contracts/compute/federation"
import { metricLabel, metricScores, metricUnit } from "../../contracts/compute/metrics"
import { componentPath } from "../../contracts/compute/references"
import { isTransfer } from "../../contracts/compute/transfer"
import type { Extensions } from "../../contracts/http/components"
import { type ExperimentConfig, isWeightEvaluation } from "../../contracts/http/experiments"
import { type EpochRecord, onlyPredicts, type RunDetail } from "../../contracts/http/runs"
import type { Trial } from "../../contracts/http/transfer"
import { sourceText } from "../components/catalog"
import { UserError } from "../errors"
import type { Plan } from "../experiments/plan"
import { assetPath } from "../models/catalog"
import { importMetadata } from "../models/imported"
import type { ComputeEnvironment, PlatformExport } from "../runtime/environments"
import { runDirectory } from "../storage/artifacts"
import { parsePlatformJson, readLog, readResult, readStatus } from "./experiment"
import { fileDigest } from "./outcome"
import { transition } from "./records"

/** 本次运行读取的已有权重：评估取被评估的模型，微调取源模型，从头训练的对照组不读取权重。 */
export function weightReference(config: ExperimentConfig, trial: Trial | null) {
  if (isWeightEvaluation(config))
    return { id: config.weight_run_id, file: config.checkpoint, digest: config.model_sha256 }
  if (isTransfer(config) && trial?.method !== "scratch")
    return { id: config.source_run_id, file: config.source_checkpoint, digest: config.source_sha256 }
  return undefined
}

/** 把已有的权重复制到本次运行目录，核对摘要后交给平台任务读取。 */
export async function stagePretrain(
  db: Database,
  dataDir: string,
  reference: NonNullable<ReturnType<typeof weightReference>>,
  dir: string,
  signal: AbortSignal,
) {
  if (reference.file !== "checkpoint") throw new UserError("此权重来自接入平台之前的运行，不能再用于评估或微调。", 422)
  const imported = importMetadata(db, reference.id)
  const base = imported ? assetPath(dataDir, reference.id) : runDirectory(dataDir, reference.id)
  const checkpoint = join(base, "checkpoint")
  if ((await fileDigest(join(checkpoint, "model.safetensors"))) !== reference.digest)
    throw new UserError("没有找到与配置摘要一致的平台权重，请从模型库重新选择。", 422)
  await mkdir(join(dir, "pretrain"), { mode: 0o700 })
  for (const name of ["model.safetensors", "label_scaler", "life_class_scaler", "scalers.json"]) {
    signal.throwIfAborted()
    const source = Bun.file(join(checkpoint, name))
    const destination = join(dir, "pretrain", name)
    if (await source.exists()) await Bun.write(destination, source)
    if (imported) {
      const file = imported.files.find((item) => item.name === `checkpoint/${name}`)
      if (!file || (await fileDigest(destination)) !== file.digest)
        throw new UserError("导入的权重或缩放文件已变化，请重新导入。", 409)
    }
  }
  return join(dir, "pretrain")
}

/** Bind each selected filename to its exact directory and digest, even if another folder has a newer copy. */
export function dataRoots(db: Database, cells: Plan["cells"]) {
  const rows = db
    .query<{ id: string; path: string }, [string]>(
      `SELECT DISTINCT s.id,s.path FROM files f JOIN sources s ON s.id=f.source_id
       WHERE f.id IN (SELECT value FROM json_each(?)) ORDER BY s.id`,
    )
    .all(JSON.stringify(cells.map((cell) => cell.liveId)))
  const indexes = new Map(rows.map((row, i) => [row.id, i]))
  const files = Object.fromEntries(
    cells.map((cell) => {
      const root = indexes.get(cell.sourceId)
      if (root === undefined) throw new UserError("电芯所在的目录已变化，请刷新索引。", 409)
      return [cell.name, { root, group: cell.group, sha256: cell.digest }]
    }),
  )
  if (Object.keys(files).length !== cells.length) throw new UserError("所选电芯存在重名文件，请核对数据划分。", 422)
  return { roots: rows.map((row) => row.path), files }
}

/**
 * 上传的组件按内容摘要写进运行目录的 components/。平台启动时把这个目录里每个 .py
 * 作为独立模块导入并注册，配置用 type 引用它们。
 */
export async function stageComponents(db: Database, dir: string, extensions?: Extensions, federationDir?: string) {
  if (!extensions && !federationDir) return undefined
  const folder = join(dir, "components")
  await mkdir(folder, { mode: 0o700 })
  if (federationDir) await copyFile(join(federationDir, "federation.py"), join(folder, "federation.py"))
  const digests = new Set(Object.values(extensions ?? {}).flatMap((entry) => (entry ? [entry.digest] : [])))
  for (const digest of digests) {
    const source = sourceText(db, digest)
    await writeFile(join(folder, `component_${digest}.py`), source, { flag: "wx", mode: 0o600 })
  }
  return folder
}

// 对照实验和导入的微调权重都需要解绑来源，保留最终阶段的组件参数。
export function standaloneTraining(doc: ReturnType<typeof parseDocument>, staged: boolean) {
  doc.deleteIn(["mate", "pretrain_path"])
  doc.setIn(["task"], { type: defaultTask("train") })
  // 分阶段微调给两个阶段各配一组组件，取 FT 阶段的那组；普通实验的组件不按阶段命名
  if (staged)
    for (const [scope, name] of [
      ["optimizers", "optimizer"],
      ["schedulers", "scheduler"],
      ["others", "early_stop"],
    ] as const) {
      const [root] = componentPath(doc, scope)
      const node = doc.getIn([root], true)
      if (!isSeq(node)) continue
      const item = node.items.find((entry) => isMap(entry) && entry.get("name") === `${name}_FT`)
      if (!item || !isMap(item)) throw new UserError("分阶段微调的配置缺少 FT 阶段的组件。", 422)
      const copy = item.clone()
      copy.set("name", name)
      doc.set(root, copy)
    }
  // 恢复训练时允许更新全部参数
  doc.setIn([...componentPath(doc, "optimizers", "optimizer"), "params", "used_parameters"], "ALL")
}

/** 迁移对照的每个运行是一个平台实验，由方法决定任务；从头训练的对照组不读取源权重。 */
function applyTrial(doc: ReturnType<typeof parseDocument>, run: RunDetail) {
  const trial = run.trial
  // BatteryLand has already materialized the sampled split and seed for this run.
  if (trial) doc.deleteIn(["mate", "transfer"])
  if (trial?.seed != null) doc.setIn(["mate", "seed"], trial.seed)
  if (trial?.method === "scratch") {
    const staged =
      taskSpec(doc.getIn(["task", "type"]))?.staged ??
      (isTransfer(run.config) && run.config.transfer_strategies.includes("staged"))
    standaloneTraining(doc, staged)
  } else if (trial?.method === "direct") doc.setIn(["task"], { type: defaultTask("evaluate") })
}

/**
 * 把运行目录准备成 deeplatform 的实验目录。划分、寿命标签和 seen/unseen 用平台的数据布局，
 * 配置是实验的 YAML 加上本次运行的绑定：设备、数据目录、并发和已有权重。
 */
export async function prepareExperiment(
  dir: string,
  run: RunDetail,
  plan: Plan,
  { roots, files }: ReturnType<typeof dataRoots>,
  binding: { device: string; workers: number; pretrain?: string; createWorkDir: () => Promise<string> },
) {
  const doc = parseDocument(run.yaml)
  const params = [...componentPath(doc, "datafactory"), "params"]
  if (isFederated(run.config)) {
    if (!plan.clients?.length || plan.cells.some((cell) => cell.client == null))
      throw new UserError("缺少联邦客户端划分。", 422)
    doc.setIn(["task"], { type: "BatteryLandFederation" })
    doc.setIn([...params, "dataset"], run.id)
    // The factory requires both arguments. Use the same window for every client.
    for (const [name, fallback] of [
      ["eval_cycle_min", 1],
      ["eval_cycle_max", run.config.early_cycles],
    ] as const) {
      const key = [...params, name]
      if (!doc.hasIn(key) && (run.config.platform?.factory.inputs?.includes(name) ?? true)) doc.setIn(key, fallback)
    }
    doc.setIn(["mate", "federation"], {
      strategy: run.config.federated_strategy,
      params: run.config.strategy_parameters ?? {},
      learning_rate: run.config.learning_rate,
      rounds: run.config.epochs,
      clients: plan.clients.length,
    })
    const assignment = Object.fromEntries(plan.cells.map((cell) => [cell.name, cell.client]))
    await writeFile(join(dir, "clients.json"), JSON.stringify(assignment, null, 2), { flag: "wx", mode: 0o600 })
  }
  const dataset = doc.getIn([...params, "dataset"])
  if (doc.errors.length || typeof dataset !== "string" || !dataset.trim())
    throw new UserError("实验配置缺少 datafactory.params.dataset。", 422)
  const split = { dataset, train: [] as string[], val: [] as string[], test: [] as string[] }
  const slot = { train: "train", validation: "val", test: "test" } as const
  const labels: Record<string, number> = {}
  const seen: Record<string, string> = {}
  for (const cell of plan.cells) {
    // 评估运行只带一组电芯，平台的评估任务从 test 组读取
    const role = onlyPredicts(run) && cell.role === "validation" ? "test" : cell.role
    split[slot[role]].push(cell.name)
    if (cell.eol !== null) labels[cell.name] = cell.eol
    if (role === "test") seen[cell.name] = "seen"
  }
  for (const folder of ["data_split", "Life labels", "seen_unseen_labels"])
    await mkdir(join(dir, folder), { mode: 0o700 })
  const json = (name: string, value: unknown) =>
    writeFile(join(dir, name), JSON.stringify(value, null, 2), { flag: "wx", mode: 0o600 })
  await Promise.all([
    json(`data_split/${encodeURIComponent(dataset)}.json`, split),
    json(`Life labels/${run.id}.json`, labels),
    json(`seen_unseen_labels/${run.id}.json`, seen),
  ])

  const mate = ["mate"]
  const inputs = run.config.platform?.factory.inputs
  const inject = (key: string, value: unknown) => {
    if (!inputs || inputs.includes(key)) doc.setIn([...params, key], doc.createNode(value))
  }
  inject("root_path", dir)
  inject("split_dir", join(dir, "data_split"))
  inject("data_root", roots)
  inject("num_workers", binding.workers)
  if (inputs?.includes("cell_manifest")) {
    const name = "cells.json"
    await json(name, files)
    inject("cell_manifest", join(dir, name))
  }
  if (inputs?.includes("raw_root")) inject("raw_root", roots)
  if (inputs?.includes("cache_dir")) inject("cache_dir", join(await binding.createWorkDir(), "cache"))
  doc.setIn([...mate, "device"], binding.device)
  // 运行组件写死设备时与 mate.device 一致；@device 引用随 mate.device 变化
  const devicePath = [...componentPath(doc, "runtime", "accelerator"), "params", "device"]
  const device = doc.getIn(devicePath)
  if (typeof device === "string" && device !== "@device") doc.setIn(devicePath, binding.device)
  // 没有寿命标签的电芯只参与预测
  if (plan.cells.some((cell) => cell.eol === null)) inject("require_labels", false)
  // 平台按验证指标保存最佳模型；没有验证组时保留末轮权重
  if (!run.counts.validation && !onlyPredicts(run)) doc.setIn([...mate, "save_stopping_checkpoint"], true)
  if (binding.pretrain) doc.setIn([...mate, "pretrain_path"], binding.pretrain)
  applyTrial(doc, run)
  await writeFile(join(dir, "config.yaml"), doc.toString({ lineWidth: 0 }), { flag: "wx", mode: 0o600 })
}

const interval = 1500
const tail = 16 * 1024
/**
 * 平台收到 SIGTERM 后把中断写进 status.json，然后才清理数据加载的子进程，后者可能要十几秒。
 * 状态落盘后日志已经完整，随即结束整个进程组；卡在原生代码里时状态迟迟不落盘，超过这段时间也强制结束。
 */
const settleStatus = 30_000
const statusGrace = 500
/** 进程退出后它的输出端随之关闭。被遗弃的子进程可能仍然持有输出端，不再等它们。 */
const settle = 2000

/**
 * 启动 deeplatform 并跟踪实验目录。每轮指标来自 metrics.jsonl，结束状态来自 status.json。
 * 日志初始化之前的启动错误不会进入 train.log，所以同时保留进程输出的末尾。
 */
export async function runExperiment(
  env: ComputeEnvironment,
  dir: string,
  gpu: string,
  signal: AbortSignal,
  record: (metrics: EpochRecord) => void,
  started: () => Promise<void>,
  components?: string,
  conversion?: PlatformExport,
) {
  const command = env.platform(dir, components, conversion)
  // POSIX 上平台进程自成一个进程组，它启动的子进程都在这个组里
  const group = process.platform !== "win32"
  const child = Bun.spawn({
    ...command,
    env: { ...command.env, CUDA_VISIBLE_DEVICES: gpu, CUBLAS_WORKSPACE_CONFIG: ":4096:8", FLWR_TELEMETRY_ENABLED: "0" },
    detached: group,
  })
  let output = ""
  const readers: ReturnType<ReadableStream<Uint8Array>["getReader"]>[] = []
  const capture = async (stream: ReadableStream<Uint8Array>) => {
    const reader = stream.getReader()
    readers.push(reader)
    const decoder = new TextDecoder()
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return
      output = (output + decoder.decode(value, { stream: true })).slice(-tail)
    }
  }
  // 进程的退出结果：输出流被取消或出错都不改变它
  const done: Promise<number> = child.exited.then(async (code) => code).catch(() => 1)
  const exited = Promise.allSettled([done, capture(child.stdout), capture(child.stderr)]).then(() => undefined)
  const kill = (info?: NodeJS.Signals) => {
    try {
      child.kill(info)
    } catch {
      // 进程已经退出
    }
  }
  let escalation: ReturnType<typeof setTimeout> | undefined
  let grace: ReturnType<typeof setTimeout> | undefined
  let stopping = false
  const stop = () => {
    // 中止信号和收尾都会调用，只执行一次
    if (stopping || child.exitCode !== null) return
    stopping = true
    kill()
    const finish = () => {
      clearTimeout(grace)
      try {
        if (group && child.pid) process.kill(-child.pid, "SIGKILL")
        else kill("SIGKILL")
      } catch {
        kill("SIGKILL")
      }
    }
    escalation = setTimeout(finish, settleStatus)
    void (async () => {
      while (child.exitCode === null) {
        // status.json 是实验目录里最后写出的状态，之后的收尾不产生任何文件
        const status = await readStatus(dir).catch(() => null)
        if (status && status.status !== "running") {
          grace = setTimeout(finish, statusGrace)
          return
        }
        await Bun.sleep(500)
      }
    })()
  }
  signal.addEventListener("abort", stop, { once: true })
  if (signal.aborted) stop()
  let cursor = 0
  let pending = ""
  let running = false
  const poll = async () => {
    const chunk = await readLog(dir, cursor, "metrics.jsonl")
    cursor = chunk.cursor
    const lines = (pending + chunk.text).split("\n")
    pending = lines.pop() ?? ""
    for (const line of lines) {
      if (!line.trim()) continue
      let metrics: EpochRecord
      try {
        metrics = parsePlatformJson(line)
      } catch {
        throw new UserError("deeplatform 写出的 metrics.jsonl 无法解析，详见运行目录。", 409)
      }
      if (!running) {
        running = true
        await started()
      }
      record(metrics)
    }
  }
  try {
    while (child.exitCode === null) {
      await Promise.race([child.exited, Bun.sleep(interval)])
      signal.throwIfAborted()
      await poll()
    }
    await exited
    const code = await done
    signal.throwIfAborted()
    await poll()
    const status = await readStatus(dir)
    if (status?.status === "completed") return
    if (status)
      throw new UserError(
        `DeepPlatform ${status.status === "failed" ? "运行失败" : "被中断"} · ${stripVTControlCharacters(status.error ?? "详见 train.log").slice(0, 300)}`,
        422,
      )
    await writeFile(join(dir, "console.log"), output, { flag: "wx" }).catch(() => {})
    const last = output.trim().split("\n").filter(Boolean).at(-1) ?? `退出码 ${code}`
    throw new UserError(`DeepPlatform 未能启动 · ${stripVTControlCharacters(last).slice(0, 300)}`, 503)
  } finally {
    signal.removeEventListener("abort", stop)
    stop()
    // 先等进程退出（停止时最多等到强制结束），再限时等输出端关闭
    await done
    let timer: ReturnType<typeof setTimeout> | undefined
    const closed = await Promise.race([
      exited.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), settle)
      }),
    ]).finally(() => clearTimeout(timer))
    if (!closed) for (const reader of readers) await reader.cancel().catch(() => {})
    await exited
    clearTimeout(escalation)
    clearTimeout(grace)
  }
}

/** 每轮指标到达时更新进度，并写一条运行记录。 */
export function recordEpoch(
  db: Database,
  id: string,
  metrics: EpochRecord,
  epoch: number,
  specs: ExperimentConfig["metrics"],
) {
  const shown = (value: number) => Number(value.toPrecision(6))
  const parts = typeof metrics.train.loss === "number" ? [`损失 ${shown(metrics.train.loss)}`] : []
  for (const [group, label] of [
    ["validation", "验证"],
    ["test", "测试"],
  ] as const) {
    const items = metricScores(specs, metrics[group])
    if (items.length)
      parts.push(`${label} ${items.map((m) => `${metricLabel(m)} ${shown(m.value)}${metricUnit(m)}`).join(" · ")}`)
  }
  db.transaction(() => {
    db.run("UPDATE runs SET epoch=? WHERE id=?", [epoch, id])
    db.run("INSERT INTO run_events(run_id,at,state,message) VALUES (?,?,?,?)", [
      id,
      Date.now(),
      "training",
      [`第 ${epoch} 轮${metrics.stage ? `（${metrics.stage} 阶段）` : ""}`, ...parts].join(" · "),
    ])
  })()
}

/** 平台结束后核对其结果覆盖了本次运行的测试电芯。结果留在实验目录里，按需读取。 */
export async function finishExperiment(db: Database, id: string, dir: string, plan: Plan, predicting: boolean) {
  const result = await readResult(dir)
  if (!result) throw new UserError("平台没有写出结果，请检查运行目录。", 409)
  // 评估运行只带一组电芯，它们全部放在平台的 test 组
  const cells = predicting ? plan.cells : plan.cells.filter((cell) => cell.role === "test")
  const byName = new Map(cells.map((cell) => [cell.name, cell]))
  for (const item of result.test_predictions) {
    const cell = byName.get(item.file_name)
    // 真值沿用该电池的标签；平台的标签是浮点数，按相对误差 1e-6 核对
    const close =
      !!cell &&
      (item.target === null || cell.eol === null || Math.abs(item.target - cell.eol) <= 1e-6 * Math.max(1, cell.eol))
    if (!close) throw new UserError("平台的预测与本次运行的测试电芯不一致。", 409)
    byName.delete(item.file_name)
  }
  if (byName.size || result.test_predictions.length !== cells.length)
    throw new UserError("平台的预测没有覆盖全部评估电芯。", 409)
  transition(
    db,
    id,
    "succeeded",
    cells.length ? `已完成 ${cells.length} 块电芯的预测。` : "训练已完成。本次未设置测试组。",
  )
}
