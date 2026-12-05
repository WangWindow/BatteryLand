"""Overview classifications, quality, integrity and delivery-manifest APIs."""

from typing import Annotated, Any, cast
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse, Response

from batteryland.api.schemas import Envelope, RequestModel
from batteryland.container import Container
from batteryland.datasets.analysis.audit_service import AnalysisAuditService

router = APIRouter(prefix="/api/v1", tags=["battery-audits"])


class ClassificationCategories(RequestModel):
    form_factor: str
    cathode: str
    anode: str
    capacity_band: str
    charge_protocol: str
    charge_control_kind: str
    discharge_protocol: str
    discharge_control_kind: str
    soc: str


class ProtocolDirection(RequestModel):
    stage_count: int
    stages_with_numeric_control: int
    control_kinds: list[str]
    stages_without_numeric_control: list[int]
    soc_outside_0_1: list[dict[str, Any]]


class ProtocolDetails(RequestModel):
    charge: ProtocolDirection
    discharge: ProtocolDirection


class ClassificationItem(RequestModel):
    battery_id: str
    source_id: str
    source_name: str
    file_name: str
    content_sha256: str
    is_duplicate: bool
    label: float | None
    cycle_count: int
    cycle_max: int | None
    first_discharge_ah: float | None
    nominal_window_ah: float | None
    nominal_capacity_ah: Any = None
    label_beyond_detail: bool
    categories: ClassificationCategories
    charge_rate_in_c: float | None
    discharge_rate_in_c: float | None
    protocol: ProtocolDetails
    flags: list[str]
    integrity_issues: int
    valid_discharge_points: int


class ClassificationPage(RequestModel):
    items: list[ClassificationItem]
    next_cursor: str | None


class Coverage(RequestModel):
    analyzed: int
    total: int
    failed: int
    pending: int


class QualityPerSource(RequestModel):
    source_id: str
    source_name: str
    cells: int
    flagged: int


class QualityReport(RequestModel):
    complete: bool
    coverage: Coverage
    generated_at: str
    unique_cells: int
    protocol_review_cells: int
    flag_counts: dict[str, int]
    flag_labels: dict[str, str]
    per_source: list[QualityPerSource]


class IntegrityReport(RequestModel):
    complete: bool
    coverage: Coverage
    window_records: int
    generated_at: str
    summary: dict[str, Any]
    per_source: list[dict[str, Any]]


def service(request: Request) -> AnalysisAuditService:
    return cast(Container, request.app.state.container).battery_audits


@router.get("/batteries/classifications", response_model=Envelope[ClassificationPage])
def classifications(
    audits: Annotated[AnalysisAuditService, Depends(service)],
    cursor: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=1000),
    source_ids: Annotated[list[UUID] | None, Query()] = None,
) -> JSONResponse:
    data = audits.classifications(
        cursor,
        limit,
        [str(source_id) for source_id in source_ids] if source_ids is not None else None,
    )
    # A thousand rich rows are cheaper to encode once than to validate through
    # pydantic again; returning a Response keeps the documented response model.
    return JSONResponse(content={"data": data})


@router.get("/batteries/quality", response_model=Envelope[QualityReport])
def quality(audits: Annotated[AnalysisAuditService, Depends(service)]) -> dict[str, Any]:
    return {"data": audits.quality()}


@router.get("/batteries/integrity", response_model=Envelope[IntegrityReport])
def integrity(audits: Annotated[AnalysisAuditService, Depends(service)]) -> dict[str, Any]:
    return {"data": audits.integrity()}


@router.get(
    "/batteries/delivery-manifest.json",
    response_model=None,
    responses={
        200: {
            "description": "Descriptive inventory manifest",
            "content": {"application/json": {"schema": {"type": "object"}}},
        }
    },
)
def delivery_manifest_json(
    audits: Annotated[AnalysisAuditService, Depends(service)],
) -> JSONResponse:
    document, _ = audits.manifest()
    return JSONResponse(
        content=document,
        headers={"Content-Disposition": 'attachment; filename="delivery_manifest.json"'},
    )


@router.get(
    "/batteries/delivery-manifest.csv",
    response_model=None,
    responses={
        200: {
            "description": "Descriptive inventory manifest",
            "content": {"text/csv": {"schema": {"type": "string"}}},
        }
    },
)
def delivery_manifest_csv(
    audits: Annotated[AnalysisAuditService, Depends(service)],
) -> Response:
    _, csv_text = audits.manifest()
    return Response(
        content=csv_text.encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="delivery_manifest.csv"'},
    )
