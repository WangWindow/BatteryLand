import { describe, expect, it } from "vitest"
import type { AnalysisRun, AnalysisRunDetail, AnalysisRunMeta, DomainShiftAnalysis } from "../src/api/types"
import {
  indexCoverage,
  kindLabel,
  kindOptions,
  parameterRows,
  progressPercent,
  progressText,
  rowSummary,
  sourceNames,
  stateLabel,
  stateOptions,
  storedAnalysis,
  storedFeatureSpace,
} from "../src/lib/analysis-run"

const meta: AnalysisRunMeta = {
  kinds: [
    { value: "battery_index", label: "分析索引" },
    { value: "domain_shift", label: "域差异分析" },
  ],
  states: [
    { value: "queued", label: "排队中" },
    { value: "running", label: "运行中" },
    { value: "succeeded", label: "已完成" },
    { value: "failed", label: "失败" },
  ],
}

function run(patch: Partial<AnalysisRun> = {}): AnalysisRun {
  return {
    id: "run-1",
    kind: "battery_index",
    title: "全库分析索引",
    state: "running",
    progress_done: 12,
    progress_total: 30,
    progress_unit: "块电池",
    params: {},
    summary: null,
    error: null,
    scheduler_job_id: null,
    created_at: "2026-12-05T10:00:00Z",
    started_at: null,
    finished_at: null,
    archived_at: null,
    ...patch,
  }
}

describe("kind/state labels and options", () => {
  it("prepends all-options and tolerates missing meta", () => {
    expect(kindOptions(meta)).toEqual([
      { value: "", label: "全部类型" },
      { value: "battery_index", label: "分析索引" },
      { value: "domain_shift", label: "域差异分析" },
    ])
    expect(stateOptions(null)).toEqual([{ value: "", label: "全部状态" }])
    expect(kindOptions(undefined)).toEqual([{ value: "", label: "全部类型" }])
  })

  it("uses backend labels and falls back to built-in names, then raw values", () => {
    expect(kindLabel(meta, "battery_index")).toBe("分析索引")
    expect(stateLabel(meta, "running")).toBe("运行中")
    expect(kindLabel(null, "domain_shift")).toBe("域差异分析")
    expect(stateLabel(null, "paused")).toBe("已暂停")
    expect(kindLabel(null, "mystery")).toBe("mystery")
    expect(stateLabel(undefined, "mystery")).toBe("mystery")
  })
})

describe("progressText and progressPercent", () => {
  it("renders unit progress for index runs", () => {
    expect(progressText(run())).toBe("12 / 30 块电池")
    expect(progressText(run({ progress_done: 1200, progress_total: 1200 }))).toBe("1,200 / 1,200 块电池")
    expect(progressPercent(run())).toBe(40)
  })

  it("renders nothing for runs without step progress", () => {
    expect(progressText(run({ progress_done: 0, progress_total: 0, progress_unit: null }))).toBeNull()
    expect(progressPercent(run({ progress_done: 0, progress_total: 0 }))).toBeNull()
  })

  it("survives runs whose counters have not been written yet", () => {
    // The generated schema types counters as numbers, but a run created and not
    // yet started can report null; the list must not crash on it.
    const notStarted = {
      progress_done: null,
      progress_total: null,
      progress_unit: null,
    } as unknown as Partial<AnalysisRun>
    expect(progressText(run(notStarted))).toBeNull()
    expect(progressPercent(run(notStarted))).toBeNull()
    expect(
      progressText(run({ progress_done: null, progress_total: 30 } as unknown as Partial<AnalysisRun>)),
    ).toBe("0 / 30 块电池")
  })

  it("still renders counts when the unit is missing but progress exists", () => {
    expect(progressText(run({ progress_unit: null }))).toBe("12 / 30")
  })
})

describe("rowSummary", () => {
  it("drops summaries that repeat the progress line", () => {
    expect(rowSummary(run({ summary: "已处理 12 / 30 块电池" }))).toBeNull()
    expect(rowSummary(run({ summary: "12 / 30 块电池" }))).toBeNull()
    expect(rowSummary(run({ progress_done: 30, summary: "100%" }))).toBeNull()
    expect(rowSummary(run())).toBeNull()
  })

  it("keeps summaries that add information", () => {
    expect(rowSummary(run({ summary: "12 块已分析，2 块读取失败" }))).toBe("12 块已分析，2 块读取失败")
    expect(
      rowSummary(
        run({
          kind: "domain_shift",
          progress_done: 0,
          progress_total: 0,
          progress_unit: null,
          summary: "比较 3 个数据集，18 个特征",
        }),
      ),
    ).toBe("比较 3 个数据集，18 个特征")
  })
})

describe("indexCoverage", () => {
  const result = {
    coverage: { analyzed: 30, failed: 2, pending: 0, total: 32 },
    sources: [
      { source_id: "calce", name: "CALCE", total: 20, analyzed: 20, failed: 0, pending: 0 },
      { source_id: "hnei", name: "HNEI", total: 12, analyzed: 10, failed: 2, pending: 0 },
    ],
  }

  it("extracts coverage and sources", () => {
    const coverage = indexCoverage(result)
    expect(coverage?.coverage).toEqual({ analyzed: 30, failed: 2, pending: 0, total: 32 })
    expect(coverage?.sources).toHaveLength(2)
    expect(coverage?.sources[0]).toMatchObject({ source_id: "calce", name: "CALCE" })
  })

  it("returns null for missing or malformed results and tolerates partial sources", () => {
    expect(indexCoverage(null)).toBeNull()
    expect(indexCoverage({})).toBeNull()
    expect(indexCoverage({ coverage: { analyzed: "x" } })).toBeNull()
    const partial = indexCoverage({ coverage: result.coverage, sources: [null, { source_id: "s1" }] })
    expect(partial?.sources).toEqual([
      { source_id: "s1", name: "s1", total: 0, analyzed: 0, failed: 0, pending: 0 },
    ])
  })
})

describe("sourceNames", () => {
  it("collects names from coverage sources and analysis datasets", () => {
    const names = sourceNames({
      sources: [{ source_id: "calce", name: "CALCE" }],
      datasets: [{ source_id: "hnei", name: "HNEI" }],
    })
    expect(names.get("calce")).toBe("CALCE")
    expect(names.get("hnei")).toBe("HNEI")
    expect(sourceNames(null).size).toBe(0)
  })
})

describe("storedAnalysis and storedFeatureSpace", () => {
  const physical: Record<string, unknown> = {
    summary: { source_count: 1 },
    representation: { feature_space: "physical" },
  }
  const model: Record<string, unknown> = {
    summary: { source_count: 1 },
    representation: { feature_space: "model" },
  }

  it("only accepts results with a summary", () => {
    expect(storedAnalysis(null)).toBeNull()
    expect(storedAnalysis({})).toBeNull()
    expect(storedAnalysis(physical)).toEqual(physical)
  })

  it("tells the feature space from representation, else model_analysis", () => {
    expect(storedFeatureSpace(physical)).toBe("physical")
    expect(storedFeatureSpace(model)).toBe("model")
    expect(storedFeatureSpace({ model_analysis: { method: "tsne" } })).toBe("model")
    expect(storedFeatureSpace({})).toBeNull()
  })
})

function detail(patch: Partial<AnalysisRunDetail> = {}): AnalysisRunDetail {
  return { ...run(), result: null, ...patch }
}

const domainResult = {
  summary: { source_count: 1, target_count: 1, feature_count: 18, sample_count: 120, sample_unit: "循环" },
  representation: {
    feature_space: "physical",
    model: null,
  },
  datasets: [
    {
      source_id: "calce",
      name: "CALCE",
      domain: "源域",
      cells: 8,
      samples: 400,
      extracted_cycles: 320,
      nominal_capacity_range: "1.1–1.2",
      temperature_coverage: 0.9,
    },
    {
      source_id: "hnei",
      name: "HNEI",
      domain: "目标域",
      cells: 6,
      samples: 300,
      extracted_cycles: 260,
      nominal_capacity_range: "1.8–2.0",
      temperature_coverage: null,
    },
  ],
} as unknown as Record<string, unknown>

describe("parameterRows", () => {
  it("describes the index scope and force flag, resolving source names", () => {
    const rows = parameterRows(
      detail({
        params: { source_ids: ["calce", "missing"], force: true },
        result: domainResult,
      }),
    )
    expect(rows).toEqual([
      { label: "范围", value: "CALCE、missing" },
      { label: "强制重建", value: "是" },
    ])
    expect(parameterRows(detail({ params: {} }))).toEqual([
      { label: "范围", value: "全部电池" },
      { label: "强制重建", value: "否" },
    ])
  })

  it("describes the domain-shift request that matters", () => {
    const rows = parameterRows(
      detail({
        kind: "domain_shift",
        params: {
          source_ids: ["calce"],
          target_ids: ["hnei"],
          level: "cycle",
          stride: 1,
          max_cycles: 200,
          minimum_coverage: 0.5,
          feature_space: "physical",
        },
        result: domainResult,
      }),
    )
    expect(rows).toEqual([
      { label: "特征空间", value: "物理特征" },
      { label: "源域数据集", value: "CALCE" },
      { label: "目标域数据集", value: "HNEI" },
      { label: "分析粒度", value: "循环级" },
      { label: "采样步长", value: "1（全部）" },
      { label: "每电池最多循环数", value: "200" },
      { label: "最低覆盖率", value: "50%" },
    ])
  })

  it("adds model settings when the stored result is a model-space analysis", () => {
    const rows = parameterRows(
      detail({
        kind: "domain_shift",
        params: {
          source_ids: ["calce"],
          target_ids: ["hnei"],
          level: "cell",
          stride: 3,
          max_cycles: 0,
          feature_space: "model",
          projection_method: "tsne",
          pool_dim: 64,
          pca_dim: 50,
          tsne_perplexity: 30,
        },
        result: {
          summary: {},
          representation: {
            feature_space: "model",
            weight_source: "checkpoint",
            checkpoint_name: "best.pt",
            model: { model_type: "cnn" },
          },
        },
      }),
    )
    expect(rows).toEqual([
      { label: "特征空间", value: "模型特征" },
      { label: "源域数据集", value: "calce" },
      { label: "目标域数据集", value: "hnei" },
      { label: "分析粒度", value: "电池级" },
      { label: "采样步长", value: "3" },
      { label: "每电池最多循环数", value: "不限" },
      { label: "模型", value: "cnn · best.pt" },
      { label: "降维方法", value: "t-SNE（PCA 预降维）" },
      { label: "池化维度", value: "64" },
      { label: "PCA 预降维维度", value: "50" },
      { label: "Perplexity", value: "30" },
    ])
  })

  it("marks random-initialised models and skips coverage for pca projection", () => {
    const rows = parameterRows(
      detail({
        kind: "domain_shift",
        params: {
          source_ids: ["a"],
          target_ids: ["b"],
          projection_method: "pca",
          pool_dim: 0,
        },
        result: {
          summary: {},
          representation: {
            feature_space: "model",
            weight_source: "random",
            initialization_seed: 42,
            model: { model_type: "resnet" },
          },
        },
      }),
    )
    expect(rows).toContainEqual({ label: "模型", value: "resnet（随机初始化）" })
    expect(rows).toContainEqual({ label: "降维方法", value: "PCA" })
    expect(rows).toContainEqual({ label: "池化维度", value: "0" })
    expect(rows.some((row) => row.label === "PCA 预降维维度")).toBe(false)
    expect(rows.some((row) => row.label === "Perplexity")).toBe(false)
    expect(rows.some((row) => row.label === "最低覆盖率")).toBe(false)
  })
})

describe("storedAnalysis typing with a full payload", () => {
  it("passes a DomainShiftAnalysis through unchanged", () => {
    const analysis: DomainShiftAnalysis = {
      analysis_run_id: "run-1",
      summary: { source_count: 1, target_count: 1, feature_count: 2, sample_count: 3, sample_unit: "循环" },
      representation: { feature_space: "physical", model: null },
      datasets: [],
      features: [],
      dropped_features: [],
      pca: { points: [], explained_variance: [], loadings: {} },
      shift: [],
      pairwise: [],
    }
    expect(storedAnalysis(analysis)).toBe(analysis)
  })
})
