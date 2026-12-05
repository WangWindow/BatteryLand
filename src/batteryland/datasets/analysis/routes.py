"""Platform APIs for on-demand battery analyses, cycle series, and trajectories."""

from typing import Annotated, Any, Literal, cast
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from pydantic import Field

from batteryland.api.schemas import Envelope, RequestModel
from batteryland.container import Container
from batteryland.datasets.analysis.service import AnalysisService

router = APIRouter(prefix="/api/v1", tags=["battery-analysis"])


class AnalysisIndexStatus(RequestModel):
    state: Literal["idle", "running", "paused"]
    queued: int
    active: int
    active_files: list[str]
    workers: int
    total: int
    analyzed: int
    failed: int
    pending: int
    current: dict[str, Any] | None
    # Set when the index paused itself because result storage failed; cleared on resume.
    error: str | None = None


class AnalysisJobRequest(RequestModel):
    source_ids: list[UUID] | None = None


class AnalysisPending(RequestModel):
    status: Literal["queued", "running"]
    battery_id: str


class TrajectorySeries(RequestModel):
    cycle: list[int | None]
    relative: list[float | None]


class BatteryAnalysisSummary(RequestModel):
    status: Literal["ready", "queued", "running", "failed", "missing"]
    battery_id: str
    source_id: str
    file_name: str
    label: float | None = None
    content_sha256: str | None = None
    cycle_count: int | None = None
    cycle_min: int | None = None
    cycle_max: int | None = None
    first_discharge_ah: float | None = None
    nominal_window_ah: float | None = None
    metadata: dict[str, Any] | None = None
    trajectory: TrajectorySeries | None = None
    duplicate_count: int | None = Field(
        default=None,
        description=(
            "Other linked battery rows that share this content digest. "
            "Identical copies count only after they are analyzed or linked."
        ),
    )
    error: str | None = None


class CyclePage(RequestModel):
    battery_id: str
    start: int
    end: int
    total: int
    number: list[int]
    discharge_ah: list[float | None]
    charge_ah: list[float | None]


class TrajectoryWrite(RequestModel):
    ids: list[UUID] = Field(default_factory=list, max_length=200)


class TrajectoryItem(RequestModel):
    battery_id: str
    source_id: str
    file_name: str
    label: float | None
    content_sha256: str | None
    metadata: dict[str, Any] | None
    points: TrajectorySeries | None
    status: str
    reason: str | None


class TrajectoryPage(RequestModel):
    items: list[TrajectoryItem]
    next_cursor: str | None


def service(request: Request) -> AnalysisService:
    return cast(Container, request.app.state.container).battery_analysis


def _pending(status: str, battery_id: str) -> JSONResponse:
    body = Envelope[AnalysisPending](
        data=AnalysisPending(status=cast(Any, status), battery_id=battery_id)
    )
    return JSONResponse(status_code=202, content=body.model_dump(mode="json"))


@router.get("/batteries/analysis", response_model=Envelope[AnalysisIndexStatus])
def analysis_index(
    analysis: Annotated[AnalysisService, Depends(service)],
) -> dict[str, Any]:
    return {"data": analysis.index_status()}


@router.post("/batteries/analysis/jobs", response_model=Envelope[AnalysisIndexStatus])
def start_analysis_index(
    analysis: Annotated[AnalysisService, Depends(service)],
    body: AnalysisJobRequest | None = None,
) -> dict[str, Any]:
    source_ids = None
    if body is not None and body.source_ids is not None:
        source_ids = [str(source_id) for source_id in body.source_ids]
    return {"data": analysis.enqueue_index(source_ids)}


@router.post("/batteries/analysis/pause", response_model=Envelope[AnalysisIndexStatus])
def pause_analysis_index(
    analysis: Annotated[AnalysisService, Depends(service)],
) -> dict[str, Any]:
    return {"data": analysis.pause()}


@router.post("/batteries/analysis/resume", response_model=Envelope[AnalysisIndexStatus])
def resume_analysis_index(
    analysis: Annotated[AnalysisService, Depends(service)],
) -> dict[str, Any]:
    return {"data": analysis.resume()}


@router.get(
    "/batteries/{battery_id}/analysis",
    response_model=Envelope[BatteryAnalysisSummary],
    responses={202: {"model": Envelope[AnalysisPending]}},
)
def battery_analysis(
    battery_id: UUID,
    analysis: Annotated[AnalysisService, Depends(service)],
) -> Any:
    data = analysis.summary(str(battery_id))
    if data["status"] in {"queued", "running"}:
        return _pending(data["status"], data["battery_id"])
    return {"data": data}


@router.get(
    "/batteries/{battery_id}/cycles",
    response_model=Envelope[CyclePage],
    responses={202: {"model": Envelope[AnalysisPending]}},
)
def battery_cycles(
    battery_id: UUID,
    analysis: Annotated[AnalysisService, Depends(service)],
    start: int = Query(default=0, ge=0),
    end: int | None = Query(default=None, ge=0),
) -> Any:
    state, page = analysis.cycles(str(battery_id), start, end)
    if state == "pending":
        return _pending(page["status"], page["battery_id"])
    return {"data": page}


@router.get(
    "/batteries/{battery_id}/cycles/{cycle}/samples",
    response_model=Envelope[dict[str, Any]],
    responses={202: {"model": Envelope[AnalysisPending]}},
)
def battery_cycle_samples(
    battery_id: UUID,
    cycle: int,
    analysis: Annotated[AnalysisService, Depends(service)],
) -> Any:
    state, payload = analysis.samples(str(battery_id), cycle)
    if state == "pending":
        return _pending(payload["status"], payload["battery_id"])
    return {"data": payload}


@router.get(
    "/batteries/{battery_id}/cycles/{cycle}/incremental-capacity",
    response_model=Envelope[dict[str, Any]],
    responses={202: {"model": Envelope[AnalysisPending]}},
)
def battery_incremental_capacity(
    battery_id: UUID,
    cycle: int,
    analysis: Annotated[AnalysisService, Depends(service)],
    phase: Literal["charge", "discharge"] | None = None,
) -> Any:
    state, payload = analysis.incremental_capacity(str(battery_id), cycle, phase)
    if state == "pending":
        return _pending(payload["status"], payload["battery_id"])
    return {"data": payload}


@router.post("/batteries/trajectories", response_model=Envelope[TrajectoryPage])
def create_trajectories(
    analysis: Annotated[AnalysisService, Depends(service)],
    body: TrajectoryWrite | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> dict[str, Any]:
    """Start paging explicit batteries, or every ready analysis when ids are absent."""
    identities = [] if body is None else [str(battery_id) for battery_id in body.ids]
    return {"data": analysis.create_trajectory_page(identities, limit)}


@router.get("/batteries/trajectories", response_model=Envelope[TrajectoryPage])
def trajectories(
    analysis: Annotated[AnalysisService, Depends(service)],
    cursor: str | None = Query(default=None, min_length=1),
    limit: int = Query(default=50, ge=1, le=200),
) -> dict[str, Any]:
    """Continue a trajectory page, or start over every ready analysis without a cursor."""
    if cursor is None:
        return {"data": analysis.default_trajectory_page(limit)}
    return {"data": analysis.trajectory_page(cursor, limit)}
