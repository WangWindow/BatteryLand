"""HTTP models for domain-shift cache, feature builds, analysis and distribution."""

from typing import Any, Literal
from uuid import UUID

from pydantic import Field

from batteryland.api.schemas import RequestModel

Domain = Literal["源域", "目标域"]
JobState = Literal["queued", "running", "completed", "completed_with_errors", "failed"]
SampleUnit = Literal["电池", "窗口", "循环"]


class ModelSelection(RequestModel):
    experiment_id: UUID
    checkpoint_id: UUID
    layer: Literal["embedding"] = "embedding"


class DirectModelSelection(RequestModel):
    model_type: str = Field(min_length=1, max_length=100)
    parameters: dict[str, Any]
    initialization_seed: int = Field(default=42, ge=0, le=99999)
    layer: Literal["embedding"] = "embedding"


class DomainShiftCacheItem(RequestModel):
    source_id: str
    name: str
    cached_files: int
    total_files: int
    missing_files: int


class DomainShiftCacheStatus(RequestModel):
    items: list[DomainShiftCacheItem]
    missing_files: int


class DomainShiftJob(RequestModel):
    id: str
    state: JobState
    source_ids: list[str]
    source_names: dict[str, str]
    stride: int
    workers: int
    feature_space: Literal["physical", "model"]
    model: ModelSelection | DirectModelSelection | None
    done: int
    total: int
    current_file: str | None
    built: int
    failed: list[tuple[str, str, str]]
    error: str | None
    created_at: str
    updated_at: str


class DomainShiftSummary(RequestModel):
    source_count: int
    target_count: int
    feature_count: int
    sample_count: int
    sample_unit: SampleUnit


class DomainShiftRepresentation(RequestModel):
    feature_space: Literal["physical", "model"]
    model: ModelSelection | DirectModelSelection | None
    # Only a model representation carries the resolved weight identity.
    model_type: str | None = None
    checkpoint_name: str | None = None
    weight_sha256: str | None = None
    weight_source: Literal["random", "checkpoint"] | None = None
    initialization_seed: int | None = None


class DomainShiftDatasetSummary(RequestModel):
    source_id: str
    name: str
    domain: Domain
    cells: int
    samples: int
    extracted_cycles: int
    nominal_capacity_range: str
    temperature_coverage: float | None


class DomainShiftFeature(RequestModel):
    name: str
    group: str


class DomainShiftDroppedFeature(RequestModel):
    feature: str
    reason: str


class DomainShiftPcaPoint(RequestModel):
    dataset: str
    dataset_name: str
    domain: Domain
    cell_uid: str
    pc1: float
    pc2: float


class DomainShiftFeatureLoading(RequestModel):
    feature: str
    loading: float


class DomainShiftPca(RequestModel):
    points: list[DomainShiftPcaPoint]
    explained_variance: list[float]
    loadings: dict[str, list[DomainShiftFeatureLoading]]


class DomainShiftShift(RequestModel):
    feature: str
    group: str
    source_mean: float
    target_mean: float
    source_std: float
    target_std: float
    wd_norm: float | None
    smd: float | None
    n_source: int
    n_target: int


class DomainShiftPair(RequestModel):
    source_id: str
    source_name: str
    target_id: str
    target_name: str
    mean_distance: float | None


class DomainShiftModelPoint(RequestModel):
    dataset: str
    dataset_name: str
    domain: Domain
    cell_uid: str
    cycle_number: int | float | None
    x: float
    y: float


class DomainShiftSimilarity(RequestModel):
    target_id: str
    target_name: str
    samples: int
    centroid_cosine_distance: float | None
    mean_nearest_source_distance: float | None
    outside_source_fraction: float | None


class DomainShiftMatch(RequestModel):
    target_id: str
    target_name: str
    cell_uid: str
    nearest_source_id: str
    nearest_source_name: str
    nearest_source_cell_uid: str
    cosine_distance: float
    outside_source: bool | None


class DomainShiftModelAnalysis(RequestModel):
    method: Literal["tsne", "pca"]
    points: list[DomainShiftModelPoint]
    input_dimensions: int
    pooled_dimensions: int
    pca_dimensions: int
    perplexity: float | None
    explained_variance: list[float]
    similarities: list[DomainShiftSimilarity]
    matches: list[DomainShiftMatch]
    reference_threshold: float | None
    warnings: list[str]


class DomainShiftAnalysis(RequestModel):
    analysis_run_id: str
    summary: DomainShiftSummary
    representation: DomainShiftRepresentation
    datasets: list[DomainShiftDatasetSummary]
    features: list[DomainShiftFeature]
    dropped_features: list[DomainShiftDroppedFeature]
    # Present only for model-feature analyses.
    model_analysis: DomainShiftModelAnalysis | None = None
    pca: DomainShiftPca
    shift: list[DomainShiftShift]
    pairwise: list[DomainShiftPair]


class DomainShiftSeriesPoint(RequestModel):
    x: float
    y: int


class DomainShiftSeries(RequestModel):
    key: str
    label: str
    points: list[DomainShiftSeriesPoint]


class DomainShiftTrendPoint(RequestModel):
    # Cycle numbers come from physical caches as floats and model features as ints.
    x: int | float
    y: float


class DomainShiftTrendSeries(RequestModel):
    key: str
    label: str
    points: list[DomainShiftTrendPoint]


class DomainShiftBoxStatistic(RequestModel):
    key: str
    label: str
    min: float
    q1: float
    median: float
    q3: float
    max: float


class DomainShiftStatistic(RequestModel):
    source_id: str
    name: str
    count: int
    mean: float
    std: float | None
    min: float
    q1: float
    median: float
    q3: float
    max: float


class DomainShiftDistribution(RequestModel):
    feature: str
    series: list[DomainShiftSeries]
    trend_series: list[DomainShiftTrendSeries]
    box_statistics: list[DomainShiftBoxStatistic]
    statistics: list[DomainShiftStatistic]
