import type { Database } from "bun:sqlite"
import { unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { parseDocument } from "yaml"
import { defaultTask, taskSpec } from "../../contracts/compute/components/catalog"
import { factoryBindings } from "../../contracts/compute/components/schema"
import { parseConfig } from "../../contracts/compute/config"
import { componentPath } from "../../contracts/compute/references"
import { isEvaluation, yamlLimit } from "../../contracts/http/experiments"
import {
  type GraphInspection,
  type ImportPlan,
  type ImportResult,
  importFiles,
} from "../../contracts/http/modelImports"
import type { ModelAsset, ModelManifest } from "../../contracts/http/models"
import { registry } from "../components/catalog"
import { fingerprint } from "../data/catalog"
import { resourceName } from "../data/datasets"
import { UserError } from "../errors"
import { scalers } from "../runs/outcome"
import { standaloneTraining } from "../runs/platform"
import type { ComputeEnvironment } from "../runtime/environments"
import { inspect } from "../storage/artifacts"
import { assetPath } from "./catalog"
import { type ImportMetadata, weightFiles } from "./imported"

interface Archive {
  kind: "weights" | "graph"
  name?: string
  epoch?: number | null
}

function reader(env: ComputeEnvironment, dir: string, signal: AbortSignal) {
  return async function read<T>(action: "archive" | "weights" | "graph" | "viq"): Promise<T> {
    const command = env.importCommand(action)
    const child = Bun.spawn({
      ...command,
      cwd: dir,
      env: { ...command.env, CUDA_VISIBLE_DEVICES: "", OMP_NUM_THREADS: "1", OPENBLAS_NUM_THREADS: "1" },
      stdin: "ignore",
      timeout: 300_000,
      signal: AbortSignal.any([command.signal, signal]),
    })
    const [exit, text] = await Promise.all([child.exited, new Response(child.stdout).text()])
    signal.throwIfAborted()
    if (exit !== 0 || !text) throw new UserError("模型检查未完成，请核对训练环境和可用内存。", 422)
    const result = JSON.parse(text)
    if (result.error) throw new UserError(`模型检查失败。${result.error}`, 422)
    return result
  }
}

/** Remove runtime bindings before validating and storing portable DeepPlatform YAML. */
function portableConfig(db: Database, text: string) {
  if (text.length > yamlLimit) throw new UserError("config.yaml 超过实验配置的长度限制。", 422)
  const doc = parseDocument(text, { prettyErrors: false })
  if (doc.errors.length || doc.warnings.length) throw new UserError("请检查 config.yaml 的 YAML 语法。", 422)
  const entries = registry(db)
  // The saved checkpoint is self-contained, including after fine-tuning or aggregation.
  const task = taskSpec(doc.getIn(["task", "type"]), entries)
  const federated = doc.hasIn(["mate", "federation"])
  let yaml: string
  try {
    const params = [...componentPath(doc, "datafactory"), "params"]
    for (const key of factoryBindings) doc.deleteIn([...params, key])
    doc.deleteIn(["mate", "save_stopping_checkpoint"])
    if (task?.kind === "transfer") {
      doc.deleteIn(["mate", "transfer"])
      standaloneTraining(doc, !!task.staged)
    } else if (federated) {
      doc.deleteIn(["mate", "federation"])
      doc.setIn(["task"], { type: defaultTask("train") })
    }
    yaml = doc.toString({ lineWidth: 0 })
  } catch {
    throw new UserError("config.yaml 的结构无效，请检查 mate、datafactory 和任务组件。", 422)
  }
  const parsed = parseConfig(yaml, undefined, entries)
  if (!parsed.config || parsed.legacy || isEvaluation(parsed.config)) {
    const problem = parsed.problems[0]
    throw new UserError(
      problem
        ? `config.yaml 第 ${problem.line} 行。${problem.message}`
        : "请选择训练权重对应的 DeepPlatform 训练配置。",
      422,
    )
  }
  if (parsed.config.extensions?.model || parsed.config.extensions?.datafactory)
    throw new UserError("导入时无法验证自定义模型或数据工厂，请先导出单文件 ONNX。", 422)
  return { config: parsed.config, yaml, name: parsed.name, federated }
}

function recordName(name: string | undefined, fallback: string) {
  if (name) return resourceName(name)
  const value = fallback
    .replace(/[\p{Cc}/\\]/gu, " ")
    .trim()
    .slice(0, 80)
  return value || "导入模型"
}

/** Prepare all files first. A single transaction publishes the resource or reuses an existing one. */
export async function registerModel(
  db: Database,
  dataDir: string,
  env: ComputeEnvironment,
  id: string,
  plan: ImportPlan,
  signal: AbortSignal,
): Promise<ImportResult> {
  const dir = assetPath(dataDir, id)
  const read = reader(env, dir, signal)
  const archive = plan.files.some((f) => f.role === "archive")
  const pack: Archive = archive
    ? await read<Archive>("archive")
    : {
        kind: plan.files.some((f) => f.role === "graph") ? "graph" : "weights",
      }
  if (archive) await unlink(join(dir, importFiles.archive))
  const kind = pack.kind
  function save(name: string, signature: string, insert: () => void): ImportResult {
    signal.throwIfAborted()
    return db.transaction(() => {
      const table = kind === "weights" ? "imported_weights" : "model_assets"
      const existing = db
        .query<{ id: string; name: string }, [string]>(`SELECT id,name FROM ${table} WHERE signature=?`)
        .get(signature)
      if (existing) return { kind, ...existing, reused: true }
      insert()
      db.run("DELETE FROM pending_removals WHERE kind='model' AND id=?", [id])
      return { kind, id, name, reused: false }
    })()
  }
  if (kind === "graph") {
    const { inspection } = await read<{ inspection: GraphInspection }>(plan.viq ? "viq" : "graph")
    const path = Bun.file(join(dir, importFiles.manifest))
    const info: ModelManifest | null = (await path.exists()) ? await path.json() : null
    const files: ModelAsset["files"] = [await inspect(dir, importFiles.graph, { digest: true })]
    if (info) files.push(await inspect(dir, importFiles.manifest, { digest: true }))
    const name = recordName(plan.name, info?.model ?? "ONNX")
    const signature = fingerprint(["import.graph.v1", files])
    return save(name, signature, () => {
      const now = Date.now()
      db.run(
        `INSERT INTO model_assets(id,name,signature,origin,state,message,created_at,finished_at,
        manifest,files,precision,inspection) VALUES(?,?,?,'upload','ready','',?,?,?,?,?,?)`,
        [
          id,
          name,
          signature,
          now,
          now,
          info ? JSON.stringify(info) : null,
          JSON.stringify(files),
          info?.precision ?? null,
          JSON.stringify(inspection),
        ],
      )
    })
  }
  const path = join(dir, importFiles.config)
  const { config, yaml, name: experiment, federated } = portableConfig(db, await Bun.file(path).text())
  const epoch = pack.epoch ?? null
  await writeFile(path, yaml, { mode: 0o600 })
  await writeFile(join(dir, "best_result.json"), JSON.stringify({ epoch }), { flag: "wx", mode: 0o600 })
  const { tensors } = await read<{ tensors: number }>("weights")
  const files = await Promise.all(weightFiles.map((file) => inspect(dir, file, { digest: true })))
  const labels = await scalers(dir)
  if (!labels) throw new UserError("无法读取标签的均值与缩放参数。", 422)
  const metadata: ImportMetadata = { epoch, archive, federated, tensors, labels, files }
  const name = recordName(plan.name, typeof pack.name === "string" ? pack.name : (experiment ?? config.model))
  const signature = fingerprint([
    "import.weights.v1",
    config,
    files.find((f) => f.name === importFiles.weights)?.digest,
    files.find((f) => f.name === importFiles.scalers)?.digest,
  ])
  return save(name, signature, () => {
    db.run("INSERT INTO imported_weights(id,name,signature,config,metadata,created_at) VALUES(?,?,?,?,?,?)", [
      id,
      name,
      signature,
      JSON.stringify(config),
      JSON.stringify(metadata),
      Date.now(),
    ])
  })
}
