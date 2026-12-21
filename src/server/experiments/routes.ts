import type { Database } from "bun:sqlite"
import Ajv from "ajv"
import { Hono } from "hono"
import { defaultSeedRepeats } from "../../contracts/compute/transfer"
import { type RestoreSelection, restoreSelectionSchema } from "../../contracts/http/datasets"
import {
  type ArchiveExperiment,
  archiveSchema,
  experimentSchema,
  numberFields,
  type SaveExperiment,
  type Submission,
  submissionSchema,
} from "../../contracts/http/experiments"
import { parallelSchema } from "../../contracts/http/system"
import { type AnalyzeDomains, analysisSchema, type ControlRequest, controlSchema } from "../../contracts/http/transfer"
import { UserError } from "../errors"
import { body } from "../input"
import type { SystemLog } from "../logs"
import { findAnalysis, getAnalysis } from "../runs/diagnostics"
import type { Scheduler } from "../runs/scheduler"
import { reclaim } from "../storage/removal"
import { diagnose } from "./domains"
import {
  archiveExperiment,
  listExperiments,
  partitions,
  sampleSummary,
  saveExperiment,
  validateExperiment,
} from "./drafts"
import { references } from "./references"
import { experimentRemoval } from "./removal"
import { revisions, revisionText } from "./revisions"
import { sourceModels } from "./transfer"

const ajv = new Ajv()
const validControl = ajv.compile<ControlRequest>(controlSchema)
const validRemoval = ajv.compile<RestoreSelection>(restoreSelectionSchema)
const validDraft = ajv.compile<SaveExperiment>(experimentSchema)
const validArchive = ajv.compile<ArchiveExperiment>(archiveSchema)
const validAnalysis = ajv.compile<AnalyzeDomains>(analysisSchema)
const validLimit = ajv.compile<{ parallelism: number }>(parallelSchema)
const validSubmission = ajv.compile<Submission>(submissionSchema)

function observationCutoff(value: string | undefined) {
  if (value === undefined) return
  const cutoff = Number(value)
  const { min, max } = numberFields.early_cycles
  if (!Number.isInteger(cutoff) || cutoff < min || cutoff > max)
    throw new UserError(`观察窗口应为 ${min} 至 ${max} 的整数。`)
  return cutoff
}

export function experimentRoutes(
  db: Database,
  dataDir: string,
  scheduler: Scheduler,
  logs: SystemLog,
  archive: { runId?: string },
) {
  const api = new Hono()
  api.put("/training/parallelism", async (c) => {
    const { parallelism } = await body(c, validLimit, 256)
    scheduler.queue.configure(parallelism)
    return c.json({ parallelism })
  })
  api.get("/devices", async (c) => c.json(await scheduler.devices.status()))
  api.delete("/training/cache", async (c) => c.json(await scheduler.clearFeatures()))
  api.get("/training", async (c) => c.json(await scheduler.trainingStatus()))
  api.post("/training/prepare", async (c) => c.json(await scheduler.trainingStatus(true)))
  api.get("/partitions", (c) =>
    c.json(partitions(db, { ...c.req.query(), cutoff: observationCutoff(c.req.query("cutoff")) })),
  )
  api.get("/partitions/:split/sample", (c) =>
    c.json(
      sampleSummary(
        db,
        c.req.param("split"),
        Number(c.req.query("size")),
        Number(c.req.query("seed")),
        Number(c.req.query("repeats") ?? defaultSeedRepeats),
        observationCutoff(c.req.query("cutoff")),
      ),
    ),
  )
  api.get("/transfer/:source/domains/:split", async (c) =>
    c.json(
      await diagnose(
        db,
        dataDir,
        c.req.param("source"),
        c.req.param("split"),
        Number(c.req.query("seed")),
        Number(c.req.query("size")),
        observationCutoff(c.req.query("cutoff")),
      ),
    ),
  )
  api.post("/transfer/analyses", async (c) =>
    c.json(await scheduler.analyzeDomains(await body(c, validAnalysis, 96 * 1024)), 202),
  )
  api.get("/transfer/analyses/:id", (c) => c.json(getAnalysis(db, c.req.param("id"))))
  api.get("/transfer/:source/projection/:split", (c) =>
    c.json(
      findAnalysis(
        db,
        c.req.param("source"),
        c.req.query("checkpoint") ?? "",
        c.req.param("split"),
        Number(c.req.query("seed")),
        Number(c.req.query("size")),
        c.req.query("cutoff") === undefined ? undefined : Number(c.req.query("cutoff")),
      ),
    ),
  )
  api.post("/transfer/analyses/:id/cancel", (c) => c.json(scheduler.cancelDiagnosis(c.req.param("id"))))
  api.get("/transfer/sources", async (c) => c.json(await sourceModels(db, dataDir)))
  api.get("/experiments/references", (c) => c.json(references(db)))
  api.get("/experiments", (c) => c.json(listExperiments(db)))
  api.get("/experiments/:id/usage", (c) => c.json(experimentRemoval(db, c.req.param("id")).preview))
  api.delete("/experiments/:id", async (c) => {
    const id = c.req.param("id")
    const { key } = await body(c, validRemoval)
    const { name, tasks } = db.transaction(() => experimentRemoval(db, id).remove(key, archive.runId))()
    logs.write("operation", "info", `已删除实验「${name}」及其配置和结果。`, { action: "delete", target: name })
    let cleaned = true
    for (const task of tasks) {
      if (!(await reclaim(db, dataDir, logs, { kind: "run", id: task.id }))) cleaned = false
    }
    return c.json({ cleaned })
  })
  api.get("/experiments/:id/revisions", (c) => c.json(revisions(db, c.req.param("id"))))
  api.get("/experiments/:id/revisions/:revision", (c) =>
    c.json(revisionText(db, c.req.param("id"), Number(c.req.param("revision")))),
  )
  api.post("/experiments/validate", async (c) =>
    c.json(await validateExperiment(db, dataDir, await body(c, validDraft, 96 * 1024))),
  )
  api.post("/experiments", async (c) => {
    const draft = await saveExperiment(db, dataDir, await body(c, validDraft, 96 * 1024))
    logs.write("operation", "info", `新建实验「${draft.name}」 · ${draft.model} · 修订 1。`, {
      action: "create",
      target: draft.name,
    })
    return c.json(draft, 201)
  })
  api.put("/experiments/:id", async (c) => {
    const input = await body(c, validDraft, 96 * 1024)
    const draft = await saveExperiment(db, dataDir, input, c.req.param("id"))
    if (draft.revision !== input.revision)
      logs.write("operation", "info", `更新实验「${draft.name}」 · ${draft.model} · 修订 ${draft.revision}。`, {
        action: "update",
        target: draft.name,
      })
    return c.json(draft)
  })
  api.post("/experiments/:id/archive", async (c) => {
    const input = await body(c, validArchive)
    const draft = archiveExperiment(db, c.req.param("id"), input)
    if (draft.revision !== input.revision)
      logs.write(
        "operation",
        "info",
        `${draft.archived ? "归档" : "还原"}实验「${draft.name}」 · 修订 ${draft.revision}。`,
        { action: draft.archived ? "archive" : "restore", target: draft.name },
      )
    return c.json(draft)
  })
  api.post("/runs/:id/controls", async (c) =>
    c.json(await scheduler.addControl(c.req.param("id"), await body(c, validControl)), 202),
  )
  api.post("/experiments/:id/runs", async (c) =>
    c.json(await scheduler.submit(c.req.param("id"), await body(c, validSubmission)), 202),
  )
  return api
}
