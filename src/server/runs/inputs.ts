import type { Database } from "bun:sqlite"
import { open, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { featureVersion } from "../../contracts/compute/training"
import { type ExperimentConfig, isEvaluation, isOnnx, isWeightEvaluation } from "../../contracts/http/experiments"
import type { Run, RunEnvironment } from "../../contracts/http/runs"
import { needsScale } from "../../contracts/http/weights"
import { fingerprint } from "../data/catalog"
import { readableError } from "../data/cells"
import type { Signals } from "../data/signals"
import { UserError } from "../errors"
import type { Plan } from "../experiments/plan"
import { assetFile, resolveAsset } from "../models/catalog"
import type { ComputeEnvironment } from "../runtime/environments"
import { extract, inputBytes, readFeatures, recordBytes } from "../runtime/training"
import { checkedFile, runDirectory, weightDirectory } from "../storage/artifacts"
import type { FeatureCache } from "../storage/features"
import { availableBytes } from "../storage/paths"

/** Resolve only the weight file the selected trial will read. */
export async function inputWeights(db: Database, dataDir: string, run: Run, plan: Plan) {
  if (isOnnx(run.config)) {
    const asset = resolveAsset(db, run.config)
    return { name: "weights.onnx", file: await assetFile(dataDir, asset, "model.onnx") }
  }
  if (plan.sourceModel && run.trial?.method !== "scratch") {
    const { source, weight } = plan.sourceModel
    // 平台保存的权重由 deeplatform 的任务读取，见 runs/platform.ts
    if (weight.name === "checkpoint") throw new UserError("平台保存的权重只能由 deeplatform 读取，请重新提交。", 409)
    return {
      name: "source.npz",
      file: await checkedFile(
        source.external ? weightDirectory(dataDir, source.id) : runDirectory(dataDir, source.id),
        weight,
      ),
    }
  }
}

export async function writeContext(dir: string, run: Run, yaml: string, plan: Plan, environment: RunEnvironment) {
  const { datasetSignature, splitSignature, cells } = plan
  const context = {
    run: run.id,
    revision: run.revision,
    clients: plan.clients,
    trial: run.trial ?? undefined,
    source: plan.sourceModel && {
      run: plan.sourceModel.source.external ? plan.sourceModel.source.external.origin : plan.sourceModel.source.id,
      asset: plan.sourceModel.source.external ? plan.sourceModel.source.id : undefined,
      fitTarget: needsScale(plan.sourceModel.source) || undefined,
      datasetVersion: plan.sourceModel.source.config.dataset_version_id,
      split: plan.sourceModel.source.config.split_id,
      weights: plan.sourceModel.weight,
      network: isWeightEvaluation(run.config) ? plan.sourceModel.source.config : undefined,
    },
    config: run.config,
    environment,
    datasetSignature,
    splitSignature,
    cells: cells.map(({ id, digest, role, eol, cellId, name, group, window, client }) => ({
      client,
      id,
      digest,
      role,
      cellId,
      window,
      name,
      group,
      eol: role === "test" || isEvaluation(run.config) ? undefined : eol,
    })),
  }
  await writeFile(join(dir, "config.yaml"), yaml, { flag: "wx" })
  await writeFile(join(dir, "context.json"), JSON.stringify(context, null, 2), { flag: "wx" })
}

export async function prepareInputs(
  config: ExperimentConfig,
  cells: Plan["cells"],
  dir: string,
  signals: Signals,
  env: ComputeEnvironment,
  cache: FeatureCache,
  signal: AbortSignal,
  progress: (done: number, reused: number) => void,
) {
  const { early_cycles: cycles, points_per_cycle: points } = config
  const perCell = inputBytes(cycles, points)
  const required = cells.length * perCell
  if ((await availableBytes(dir)) < required) {
    throw new UserError(
      `输入文件需要约 ${Math.ceil(required / 1024 ** 2)} MiB。计算目录可用空间不足，请清理缓存或更换计算盘。`,
      507,
    )
  }
  await signals.verifyLabels(cells, signal)
  const output = await open(join(dir, "inputs.f32"), "wx")
  let reused = 0
  try {
    for (const [index, cell] of cells.entries()) {
      signal.throwIfAborted()
      try {
        const { result } = await signals.withCell(
          cell.sourceId,
          cell.liveId,
          async (fd, digest) => {
            if (digest !== cell.digest) throw new UserError("文件内容与保存的版本不一致，请重新检查数据。", 409)
            signal.throwIfAborted()
            const key = fingerprint([featureVersion, "record-2", digest, cycles, points])
            const saved = await cache.get(key, recordBytes(cycles, points))
            if (saved) {
              reused++
              return saved
            }
            const values = await extract(env, dir, fd, digest, config, signal)
            await cache.put(key, values, (cells.length - index) * perCell)
            return values
          },
          signal,
        )
        const { window, values } = readFeatures(result, cell.eol)
        cell.window = window
        await output.writeFile(values)
        progress(index + 1, reused)
      } catch (error) {
        signal.throwIfAborted()
        const failure = readableError(error)
        throw new UserError(`${cell.name} · ${failure.message}`, failure.status)
      }
    }
  } finally {
    await output.close()
  }
}
