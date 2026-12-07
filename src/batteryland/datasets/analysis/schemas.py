"""Response models for cycle samples and incremental-capacity curves."""

from typing import Literal

from batteryland.api.schemas import RequestModel

CycleSamplePoint = tuple[
    float | int | None,
    float | None,
    float | None,
    float | None,
    float | None,
    float | None,
]


class CycleSampleFeatures(RequestModel):
    basis: Literal["all_original_samples"]
    voltage_valid_points: int
    voltage_min_V: float | None
    voltage_max_V: float | None
    voltage_span_V: float | None
    current_valid_points: int
    current_abs_peak_A: float | None
    temperature_valid_points: int
    temperature_min_C: float | None
    temperature_max_C: float | None
    temperature_span_C: float | None
    discharge_capacity_valid_points: int
    max_discharge_capacity_Ah: float | None
    charge_capacity_valid_points: int
    max_charge_capacity_Ah: float | None


class CycleSample(RequestModel):
    index: int
    number: int | float | str | None
    point_count: int
    sample_indices: list[int]
    duration_min: float | None
    points: list[CycleSamplePoint]
    time_unit: Literal["min", "sample"]
    features: CycleSampleFeatures
    content_sha256: str


class IncrementalMethod(RequestModel):
    basis: Literal["all_original_samples"]
    voltage_bin_V: float
    smoothing_bins: int
    minimum_samples: int
    minimum_derivative_bins: int
    current_tolerance_fraction: float
    discharge_sign: str


class IncrementalCurve(RequestModel):
    status: Literal["ready", "unavailable"]
    reason: str | None
    sample_count: int
    voltage_span_V: float | None
    voltage_range_V: tuple[float, float] | None
    derivative_bins: int
    points: list[tuple[float, float]]


class IncrementalCapacity(RequestModel):
    index: int
    number: int | float | str | None
    method: IncrementalMethod
    # One phase is returned when the caller filters; both are returned otherwise.
    charge: IncrementalCurve | None = None
    discharge: IncrementalCurve | None = None
    phase: Literal["charge", "discharge"] | None = None
    # The filtered phase response omits the content digest.
    content_sha256: str | None = None
