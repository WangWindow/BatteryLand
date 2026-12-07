"""Response models for the single-model SOH curves."""

from batteryland.api.schemas import RequestModel


class SohCurvePoint(RequestModel):
    cycle: float
    soh: float


class SohCurveItem(RequestModel):
    battery_id: str
    file_name: str
    cell_id: str
    points: list[SohCurvePoint]


class SohCurvesResult(RequestModel):
    source_name: str
    items: list[SohCurveItem]
    warnings: list[str]
