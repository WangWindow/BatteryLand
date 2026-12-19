import type { Database } from "bun:sqlite"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { isMap, isSeq, parseDocument } from "yaml"
import { isTransfer } from "../../contracts/compute/transfer"
import type { Extensions } from "../../contracts/http/components"
import {
  type ExperimentConfig,
  type InferenceConfig,
  isOnnx,
  isWeightEvaluation,
} from "../../contracts/http/experiments"
import {
  type Artifact,
  type EpochRecord,
  type Estimate,
  type Metrics,
  type MetricValues,
  onlyPredicts,
  platformArtifacts,
  type RunDetail,
} from "../../contracts/http/runs"
import type { Trial } from "../../contracts/http/transfer"
import { sourceText } from "../components/catalog"
import { UserError } from "../errors"
import type { Plan } from "../experiments/plan"
import { assetFile, resolveAsset } from "../models/catalog"
import type { ComputeEnvironment } from "../runtime/environments"
import { checkedFile, inspect, runDirectory } from "../storage/artifacts"
import { readLog, readResult, readScalers, readStatus } from "./experiment"
import { transition } from "./records"

/** 本次运行读取的已有权重：评估取被评估的模型，微调取源模型，从头训练的对照组不读取权重。 */
export function weightReference(config: ExperimentConfig, trial: Trial | null) {
  if (isOnnx(config)) return { id: config.model_asset_id, file: "model.onnx", digest: config.model_sha256 }
  if (isWeightEvaluation(config))
    return { id: config.weight_run_id, file: config.checkpoint, digest: config.model_sha256 }
  if (isTransfer(config) && trial?.method !== "scratch")
    return { id: config.source_run_id, file: config.source_checkpoint, digest: config.source_sha256 }
  return undefined
}

/** 把已有的权重或 ONNX 模型复制到本次运行目录，核对摘要后交给平台任务读取。 */
export async function stagePretrain(
  db: Database,
  dataDir: string,
  run: RunDetail,
  reference: NonNullable<ReturnType<typeof weightReference>>,
  dir: string,
  signal: AbortSignal,
) {
  if (reference.file === "model.onnx") {
    await mkdir(join(dir, "pretrain"), { mode: 0o700 })
    await Bun.write(
      join(dir, "pretrain", "model.onnx"),
      await assetFile(dataDir, resolveAsset(db, run.config as InferenceConfig), "model.onnx"),
    )
    return join(dir, "pretrain")
  }
  if (reference.file !== "checkpoint") throw new UserError("此权重来自接入平台之前的运行，不能再用于评估或微调。", 422)
  const row = db.query<{ artifacts: string }, [string]>("SELECT artifacts FROM runs WHERE id=?").get(reference.id)
  const files: Artifact[] = JSON.parse(row?.artifacts ?? "[]")
  const model = files.find((file) => file.name === "checkpoint/model.safetensors")
  if (!model || model.digest !== reference.digest)
    throw new UserError("没有找到与配置摘要一致的平台权重，请从模型库重新选择。", 422)
  await mkdir(join(dir, "pretrain"), { mode: 0o700 })
  for (const name of ["model.safetensors", "label_scaler", "life_class_scaler", "scalers.json"]) {
    const item = files.find((file) => file.name === `checkpoint/${name}`)
    if (!item) continue
    signal.throwIfAborted()
    await Bun.write(join(dir, "pretrain", name), await checkedFile(runDirectory(dataDir, reference.id), item))
  }
  return join(dir, "pretrain")
}

/** 平台按文件名区分电芯。Tongji 的寿命标签把文件名里的 -- 记作 -#。 */
export function labelKey(name: string) {
  return name.startsWith("Tongji") ? name.replaceAll("--", "-#") : name
}

/** 电芯所在的各个数据源目录。平台的 data_root 在这些目录的子目录里按文件名查找电芯。 */
export function dataRoots(db: Database, cells: Plan["cells"]) {
  const rows = db
    .query<{ path: string }, [string]>(
      `SELECT DISTINCT s.path FROM files f JOIN sources s ON s.id=f.source_id
       WHERE f.id IN (SELECT value FROM json_each(?)) ORDER BY s.path`,
    )
    .all(JSON.stringify(cells.map((cell) => cell.liveId)))
  if (rows.length !== new Set(cells.map((cell) => cell.sourceId)).size)
    throw new UserError("电芯所在的目录已变化，请刷新目录索引后重新提交。", 409)
  return rows.map((row) => row.path)
}

/**
 * 上传的组件按内容摘要写进运行目录的 components/。平台启动时把这个目录里每个 .py
 * 作为独立模块导入并注册，配置用 type 引用它们。
 */
export async function stageComponents(db: Database, dir: string, extensions?: Extensions) {
  if (!extensions) return undefined
  const folder = join(dir, "components")
  await mkdir(folder, { mode: 0o700 })
  for (const [scope, entry] of Object.entries(extensions))
    if (entry)
      await writeFile(join(folder, `${scope}_${entry.digest.slice(0, 16)}.py`), sourceText(db, entry.digest), {
        flag: "wx",
        mode: 0o600,
      })
  return folder
}

/** 迁移对照的每个运行是一个平台实验，由方法决定任务；从头训练的对照组不读取源权重。 */
function applyTrial(doc: ReturnType<typeof parseDocument>, run: RunDetail) {
  const trial = run.trial
  if (trial?.seed != null) doc.setIn(["mate", "seed"], trial.seed)
  if (trial?.method === "scratch") {
    doc.deleteIn(["mate", "pretrain_path"])
    doc.setIn(["task"], { type: "BatteryLifeRun" })
    // 分阶段微调给两个阶段各配一组组件，对照组取 FT 阶段的那组
    for (const [scope, name] of [
      ["optimizers", "optimizer"],
      ["schedulers", "scheduler"],
      ["others", "early_stop"],
    ]) {
      const node = doc.getIn([scope], true)
      if (!isSeq(node)) continue
      const item = node.items.find((entry) => isMap(entry) && String(entry.get("name") ?? "").endsWith("_FT"))
      if (!item || !isMap(item)) throw new UserError("分阶段微调的配置缺少 FT 阶段的组件。", 422)
      const copy = item.clone()
      copy.set("name", name)
      doc.set(scope, copy)
    }
    // 对照组训练全部参数
    doc.setIn(["optimizers", "params", "used_parameters"], "ALL")
  } else if (trial?.method === "direct") doc.setIn(["task"], { type: "BatteryLifeEvaluate" })
}

/**
 * 把运行目录准备成 deeplatform 的实验目录。划分、寿命标签和 seen/unseen 用平台的数据布局，
 * 配置是实验的 YAML 加上本次运行的绑定：设备、数据目录、并发和已有权重。
 */
export async function prepareExperiment(
  dir: string,
  run: RunDetail,
  plan: Plan,
  roots: string[],
  binding: { device: string; workers: number; pretrain?: string },
) {
  const doc = parseDocument(run.yaml)
  const dataset = doc.getIn(["datafactory", "params", "dataset"])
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
    if (cell.eol !== null) labels[labelKey(cell.name)] = cell.eol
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

  const params = ["datafactory", "params"]
  const mate = ["mate"]
  doc.setIn([...params, "root_path"], dir)
  doc.setIn([...params, "split_dir"], join(dir, "data_split"))
  doc.setIn([...params, "data_root"], roots)
  doc.setIn([...params, "num_workers"], binding.workers)
  doc.setIn([...mate, "device"], binding.device)
  // 运行组件写死设备时与 mate.device 一致；@device 引用随 mate.device 变化
  const device = doc.getIn(["runtime", "params", "device"])
  if (typeof device === "string" && !device.startsWith("@")) doc.setIn(["runtime", "params", "device"], binding.device)
  // 没有寿命标签的电芯只参与预测
  if (plan.cells.some((cell) => cell.eol === null)) doc.setIn([...params, "require_labels"], false)
  // 平台按验证指标保存最佳模型；没有验证组时保留末轮权重
  if (!run.counts.validation && !onlyPredicts(run)) doc.setIn([...mate, "save_stopping_checkpoint"], true)
  if (binding.pretrain) doc.setIn([...mate, "pretrain_path"], binding.pretrain)
  if (isOnnx(run.config)) {
    // 计算图的输入形状在导出时固定为 [1, N, 3, P]：只取完整窗口，每块电池推理一次
    doc.setIn(["model"], { type: "ONNX", name: "model", params: { directory: binding.pretrain } })
    doc.setIn([...params, "eval_cycle_min"], run.config.early_cycles)
    doc.setIn([...params, "eval_cycle_max"], run.config.early_cycles)
  }
  applyTrial(doc, run)
  await writeFile(join(dir, "config.yaml"), doc.toString({ lineWidth: 0 }), { flag: "wx", mode: 0o600 })
}

const interval = 1500
const tail = 16 * 1024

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
) {
  const command = env.platform(dir, components)
  const child = Bun.spawn({
    ...command,
    env: { ...command.env, CUDA_VISIBLE_DEVICES: gpu, CUBLAS_WORKSPACE_CONFIG: ":4096:8" },
    signal,
  })
  let output = ""
  const capture = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) output = (output + decoder.decode(chunk, { stream: true })).slice(-tail)
  }
  const captured = Promise.all([capture(child.stdout), capture(child.stderr)])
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
        metrics = JSON.parse(line.replace(/\bNaN\b|-?Infinity/g, "null"))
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
    const [code] = await Promise.all([child.exited, captured])
    signal.throwIfAborted()
    await poll()
    const status = await readStatus(dir)
    if (status?.status === "completed") return
    if (status)
      throw new UserError(
        `deeplatform ${status.status === "failed" ? "运行失败" : "被中断"}：${(status.error ?? "详见 train.log").slice(0, 300)}`,
        422,
      )
    await writeFile(join(dir, "console.log"), output, { flag: "wx" }).catch(() => {})
    const last = output.trim().split("\n").filter(Boolean).at(-1) ?? `退出码 ${code}`
    throw new UserError(`deeplatform 未能启动：${last.slice(0, 300)}`, 503)
  } finally {
    if (child.exitCode === null) child.kill()
    await Promise.allSettled([child.exited, captured])
  }
}

/** 平台的 mape 是 0 到 1 的比例，工作台按百分数展示；准确率已经是百分数。 */
const percent = (name: string, value: number) => (name === "mape" ? value * 100 : value)

/** 每轮指标到达时更新进度，并写一条运行记录。 */
export function recordEpoch(db: Database, id: string, metrics: EpochRecord, epoch: number) {
  const shown = (value: unknown) => (typeof value === "number" ? Number(value.toPrecision(6)) : "—")
  const parts = [`损失 ${shown(metrics.train.loss)}`]
  for (const [group, label] of [
    ["validation", "验证"],
    ["test", "测试"],
  ] as const)
    for (const key of ["mae", "rmse", "mape"])
      if (typeof metrics[group][key] === "number") parts.push(`${label} ${key} ${shown(metrics[group][key])}`)
  db.transaction(() => {
    db.run("UPDATE runs SET epoch=? WHERE id=?", [epoch, id])
    db.run("INSERT INTO run_events(run_id,at,state,message) VALUES (?,?,?,?)", [
      id,
      Date.now(),
      "training",
      `第 ${epoch} 轮${metrics.stage ? `（${metrics.stage} 阶段）` : ""} · ${parts.join(" · ")}`,
    ])
  })()
}

/** 展示的指标取自平台：YAML 里声明的 metric 组件各有 best_result.json 中的一项。 */
function platformMetrics(test: MetricValues, specs: RunDetail["config"]["metrics"], rows: Estimate[]): Metrics | null {
  const evaluated = rows.filter((row) => row.actual !== null).length
  if (!evaluated) return null
  const value = (name: string) => {
    if (typeof test[name] !== "number") throw new UserError(`平台没有输出 ${name} 指标，请检查运行目录。`, 409)
    return test[name] as number
  }
  return {
    evaluated,
    mae: value("mae"),
    rmse: value("rmse"),
    mape: percent("mape", value("mape")),
    requested: specs?.map(({ name, type }) => ({
      name,
      value: percent(name, value(name)),
      percent: type === "mape" || type === "accuracy",
    })),
    coverage: null,
    meanWidth: null,
  }
}

/** 运行成功后归档平台写出的文件。预测按文件名对应到本次运行的测试电芯。 */
export async function publishExperiment(
  db: Database,
  id: string,
  dir: string,
  plan: Plan,
  signal: AbortSignal,
  predicting: boolean,
  final: { epoch: number; best: number | null },
) {
  const run = db.query<{ state: string; config: string }, [string]>("SELECT state,config FROM runs WHERE id=?").get(id)
  const result = await readResult(dir)
  if (run?.state !== "evaluating" || !result) throw new UserError("平台没有写出完整的结果，请检查运行目录。", 409)
  // 评估运行只带一组电芯，它们全部放在平台的 test 组
  const cells = predicting ? plan.cells : plan.cells.filter((cell) => cell.role === "test")
  const byName = new Map(cells.map((cell) => [cell.name, cell]))
  const rows: Estimate[] = []
  for (const item of result.test_predictions) {
    const cell = byName.get(item.file_name)
    // 真值沿用该电池的标签；平台的标签是浮点数，按相对误差 1e-6 核对
    const close =
      !!cell &&
      (item.target === null || cell.eol === null || Math.abs(item.target - cell.eol) <= 1e-6 * Math.max(1, cell.eol))
    if (!close) throw new UserError("平台的预测与本次运行的测试电芯不一致。", 409)
    rows.push({
      id: cell.id,
      estimate: item.prediction,
      lower: null,
      upper: null,
      sourceId: cell.sourceId,
      digest: cell.digest,
      name: cell.name,
      group: cell.group,
      actual: item.target,
    })
  }
  if (rows.length !== cells.length) throw new UserError("平台的预测没有覆盖全部测试电芯。", 409)
  // 评估运行不保存权重，标签缩放取自它读取的 checkpoint
  const scalers = (await readScalers(dir)) ?? (await readScalers(join(dir, "pretrain")))
  const files: Artifact[] = []
  for (const name of platformArtifacts) {
    signal.throwIfAborted()
    try {
      files.push(await inspect(dir, name))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
  }
  if (!files.some((file) => file.name === "config.yaml") || !files.some((file) => file.name === "status.json"))
    throw new UserError("平台没有写出完整的产物，请检查运行目录。", 409)
  signal.throwIfAborted()
  db.transaction(() => {
    // 最佳轮次由平台的早停规则选出，验证误差取该轮的验证 MAE
    db.run(
      "UPDATE runs SET estimates=?,metrics=?,artifacts=?,label_mean=?,label_scale=?,epoch=?,best_epoch=?,validation=? WHERE id=?",
      [
        JSON.stringify(rows),
        JSON.stringify(platformMetrics(result.test, JSON.parse(run.config).metrics, rows)),
        JSON.stringify(files),
        scalers?.mean ?? null,
        scalers?.scale ?? null,
        final.epoch,
        final.best,
        result.validation?.mae ?? null,
        id,
      ],
    )
    transition(
      db,
      id,
      "succeeded",
      rows.length
        ? `已归档结果，完成 ${rows.length} 块电芯的预测。`
        : "训练已完成，已归档权重和每轮指标。本次未设置测试组。",
    )
  })()
}
