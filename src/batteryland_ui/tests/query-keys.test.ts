import { describe, expect, it } from "vitest"
import { experimentScopedKeys, qk } from "../src/lib/query-keys"

describe("query keys", () => {
  it("keeps every existing key array identical", () => {
    const keys = {
      analysisRunMeta: qk.analysisRunMeta(),
      analysisRuns: qk.analysisRuns("calce", "domain_shift", "succeeded", 2),
      analysisRunsPrefix: qk.analysisRunsPrefix(),
      analysisRun: qk.analysisRun("run-1"),
      operationLogMeta: qk.operationLogMeta(),
      operationLogs: qk.operationLogs("dataset", "dataset", 3),

      experiments: qk.experiments(true, "calce", "succeeded", 2),
      experimentsPrefix: qk.experimentsPrefix(),
      experimentsSucceeded: qk.experimentsSucceeded("single-model"),
      experimentSources: qk.experimentSources(),
      experiment: qk.experiment("experiment-1"),
      experimentTemplate: qk.experimentTemplate("template-1"),
      experimentStatus: qk.experimentStatus("experiment-1"),
      experimentMetrics: qk.experimentMetrics("experiment-1"),
      result: qk.result("experiment-1"),
      artifacts: qk.artifacts("experiment-1"),
      artifactPreview: qk.artifactPreview("artifact-1"),
      logs: qk.logs("experiment-1", "console", "cursor-1"),
      logsPrefix: qk.logsPrefix("experiment-1"),

      splitList: qk.splitList(2, "calce"),
      splitsPrefix: qk.splitsPrefix(),
      splitSelect: qk.splitSelect(),
      split: qk.split("split-1"),
      splitMembers: qk.splitMembers("split-1", "train", 2, "B1"),
      splitMergePreview: qk.splitMergePreview("merge-key"),
      splitMergeSources: qk.splitMergeSources(),
      splitsSummary: qk.splitsSummary(),
      sources: qk.sources(),
      datasetRoots: qk.datasetRoots(),
      batteries: qk.batteries("source-1", "B1", 2),
      batteriesPrefix: qk.batteriesPrefix(),
      catalogStatus: qk.catalogStatus(),
      logicalDatasets: qk.logicalDatasets(),
      logicalDataset: qk.logicalDataset("dataset-1"),
      logicalDatasetMembers: qk.logicalDatasetMembers("dataset-1", 2),
      battery: qk.battery("battery-1"),
      selectionPreview: qk.selectionPreview("selection-1", 2),

      batteryPicker: qk.batteryPicker("source-1", "B1"),
      batteryCyclesWindow: qk.batteryCyclesWindow("battery-1", 10, 20),
      batteryIncremental: qk.batteryIncremental("battery-1", 2),
      batteryAnalysis: qk.batteryAnalysis("battery-1"),
      batteryCycles: qk.batteryCycles("battery-1"),
      batterySample: qk.batterySample("battery-1", 2),
      batteryDetail: qk.batteryDetail("battery-1"),

      dataOverviewPrefix: qk.dataOverviewPrefix(),
      dataOverviewClassifications: qk.dataOverviewClassifications(),
      dataOverviewTrajectories: qk.dataOverviewTrajectories(["battery-1", "battery-2"]),
      dataOverviewTrajectoriesPrefix: qk.dataOverviewTrajectoriesPrefix(),
      dataOverviewQuality: qk.dataOverviewQuality(),
      dataOverviewIntegrity: qk.dataOverviewIntegrity(),
      batteryAnalysisIndex: qk.batteryAnalysisIndex(),

      schedulerJobs: qk.schedulerJobs(),
      schedulerStatus: qk.schedulerStatus(),
      resources: qk.resources(),
      trendsClassifications: qk.trendsClassifications(),

      domainShiftModels: qk.domainShiftModels(),
      domainShiftCache: qk.domainShiftCache(["source-1"], 2, { level: "battery" }),
      domainShiftCachePrefix: qk.domainShiftCachePrefix(),
      domainShiftJob: qk.domainShiftJob("job-1"),
      domainShiftDistribution: qk.domainShiftDistribution(
        { dataset: "calce" },
        "capacity",
        "dataset",
        40,
        true,
      ),

      checkpoints: qk.checkpoints("component-1", "experiment-1", "cpmlp", 2),
      checkpointsPrefix: qk.checkpointsPrefix(),
      checkpointPicker: qk.checkpointPicker(),
      checkpoint: qk.checkpoint("checkpoint-1"),
      components: qk.components(),
      componentSchema: qk.componentSchema("model", "CPMLP"),
      componentSource: qk.componentSource("model", "CPMLP"),

      federatedPreview: qk.federatedPreview("preview-key"),
      federatedSplit: qk.federatedSplit("federated-1"),
      federatedSplitMembers: qk.federatedSplitMembers("federated-1", "client-1", 2, "B1"),

      trainingTasks: qk.trainingTasks(),
      trainingConfigSchema: qk.trainingConfigSchema(),
      editorCheckpoints: qk.editorCheckpoints(),
      singleModelSohCurves: qk.singleModelSohCurves("experiment-1", "calce", ["B1.pkl"]),
      multiModelSohCurves: qk.multiModelSohCurves("calce", ["B1.pkl"]),
    }
    // Every factory must appear here, so a new key cannot skip the proof.
    expect(Object.keys(keys).sort()).toEqual(Object.keys(qk).sort())
    expect(keys).toMatchInlineSnapshot(`
      {
        "analysisRun": [
          "analysis-run",
          "run-1",
        ],
        "analysisRunMeta": [
          "analysis-run-meta",
        ],
        "analysisRuns": [
          "analysis-runs",
          "calce",
          "domain_shift",
          "succeeded",
          2,
        ],
        "analysisRunsPrefix": [
          "analysis-runs",
        ],
        "artifactPreview": [
          "artifact-preview",
          "artifact-1",
        ],
        "artifacts": [
          "artifacts",
          "experiment-1",
        ],
        "batteries": [
          "batteries",
          "source-1",
          "B1",
          2,
        ],
        "batteriesPrefix": [
          "batteries",
        ],
        "battery": [
          "battery",
          "battery-1",
        ],
        "batteryAnalysis": [
          "battery-detail",
          "analysis",
          "battery-1",
        ],
        "batteryAnalysisIndex": [
          "battery-analysis-index",
        ],
        "batteryCycles": [
          "battery-detail",
          "cycles",
          "battery-1",
        ],
        "batteryCyclesWindow": [
          "battery-detail",
          "cycles-window",
          "battery-1",
          10,
          20,
        ],
        "batteryDetail": [
          "battery-detail",
          "battery",
          "battery-1",
        ],
        "batteryIncremental": [
          "battery-detail",
          "incremental",
          "battery-1",
          2,
        ],
        "batteryPicker": [
          "battery-detail",
          "picker",
          "source-1",
          "B1",
        ],
        "batterySample": [
          "battery-detail",
          "sample",
          "battery-1",
          2,
        ],
        "catalogStatus": [
          "catalog-status",
        ],
        "checkpoint": [
          "checkpoint",
          "checkpoint-1",
        ],
        "checkpointPicker": [
          "checkpoints",
          "picker",
        ],
        "checkpoints": [
          "checkpoints",
          "component-1",
          "experiment-1",
          "cpmlp",
          2,
        ],
        "checkpointsPrefix": [
          "checkpoints",
        ],
        "componentSchema": [
          "component-schema",
          "model",
          "CPMLP",
        ],
        "componentSource": [
          "component-source",
          "model",
          "CPMLP",
        ],
        "components": [
          "components",
        ],
        "dataOverviewClassifications": [
          "data-overview",
          "classifications",
        ],
        "dataOverviewIntegrity": [
          "data-overview",
          "integrity",
        ],
        "dataOverviewPrefix": [
          "data-overview",
        ],
        "dataOverviewQuality": [
          "data-overview",
          "quality",
        ],
        "dataOverviewTrajectories": [
          "data-overview",
          "trajectories",
          [
            "battery-1",
            "battery-2",
          ],
        ],
        "dataOverviewTrajectoriesPrefix": [
          "data-overview",
          "trajectories",
        ],
        "datasetRoots": [
          "dataset-roots",
        ],
        "domainShiftCache": [
          "domain-shift-cache",
          [
            "source-1",
          ],
          2,
          {
            "level": "battery",
          },
        ],
        "domainShiftCachePrefix": [
          "domain-shift-cache",
        ],
        "domainShiftDistribution": [
          "domain-shift-distribution",
          {
            "dataset": "calce",
          },
          "capacity",
          "dataset",
          40,
          true,
        ],
        "domainShiftJob": [
          "domain-shift-job",
          "job-1",
        ],
        "domainShiftModels": [
          "domain-shift-models",
        ],
        "editorCheckpoints": [
          "checkpoints",
          "editor",
        ],
        "experiment": [
          "experiment",
          "experiment-1",
        ],
        "experimentMetrics": [
          "experiment-metrics",
          "experiment-1",
        ],
        "experimentSources": [
          "experiments",
          "checkpoint-sources",
        ],
        "experimentStatus": [
          "experiment-status",
          "experiment-1",
        ],
        "experimentTemplate": [
          "experiment-template",
          "template-1",
        ],
        "experiments": [
          "experiments",
          true,
          "calce",
          "succeeded",
          2,
        ],
        "experimentsPrefix": [
          "experiments",
        ],
        "experimentsSucceeded": [
          "experiments",
          "single-model",
          "succeeded",
        ],
        "federatedPreview": [
          "federated-preview",
          "preview-key",
        ],
        "federatedSplit": [
          "federated-split",
          "federated-1",
        ],
        "federatedSplitMembers": [
          "federated-split-members",
          "federated-1",
          "client-1",
          2,
          "B1",
        ],
        "logicalDataset": [
          "logical-dataset",
          "dataset-1",
        ],
        "logicalDatasetMembers": [
          "logical-dataset-members",
          "dataset-1",
          2,
        ],
        "logicalDatasets": [
          "logical-datasets",
        ],
        "logs": [
          "logs",
          "experiment-1",
          "console",
          "cursor-1",
        ],
        "logsPrefix": [
          "logs",
          "experiment-1",
        ],
        "multiModelSohCurves": [
          "multi-model-soh-curves",
          "calce",
          [
            "B1.pkl",
          ],
        ],
        "operationLogMeta": [
          "operation-log-meta",
        ],
        "operationLogs": [
          "operation-logs",
          "dataset",
          "dataset",
          3,
        ],
        "resources": [
          "resources",
        ],
        "result": [
          "result",
          "experiment-1",
        ],
        "schedulerJobs": [
          "scheduler-jobs",
        ],
        "schedulerStatus": [
          "scheduler-status",
        ],
        "selectionPreview": [
          "selection-preview",
          "selection-1",
          2,
        ],
        "singleModelSohCurves": [
          "single-model-soh-curves",
          "experiment-1",
          "calce",
          [
            "B1.pkl",
          ],
        ],
        "sources": [
          "sources",
        ],
        "split": [
          "split",
          "split-1",
        ],
        "splitList": [
          "splits",
          2,
          "calce",
        ],
        "splitMembers": [
          "split-members",
          "split-1",
          "train",
          2,
          "B1",
        ],
        "splitMergePreview": [
          "splits-merge-preview",
          "merge-key",
        ],
        "splitMergeSources": [
          "splits-merge-sources",
        ],
        "splitSelect": [
          "splits",
          "select",
        ],
        "splitsPrefix": [
          "splits",
        ],
        "splitsSummary": [
          "splits-summary",
        ],
        "trainingConfigSchema": [
          "training",
          "config-schema",
        ],
        "trainingTasks": [
          "training",
          "tasks",
        ],
        "trendsClassifications": [
          "trends",
          "classifications",
        ],
      }
    `)
  })

  it("keeps undefined ids in the same position", () => {
    expect(qk.experiment(undefined)).toEqual(["experiment", undefined])
    expect(qk.split(null)).toEqual(["split", null])
    expect(qk.artifactPreview(undefined)).toEqual(["artifact-preview", undefined])
  })

  it("scopes the experiment deletion cleanup to every per-run query", () => {
    expect(experimentScopedKeys("experiment-1")).toEqual([
      ["experiment", "experiment-1"],
      ["result", "experiment-1"],
      ["artifacts", "experiment-1"],
      ["logs", "experiment-1"],
    ])
  })
})
