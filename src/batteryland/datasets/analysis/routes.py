"""Platform APIs for on-demand battery analyses, cycle series, and trajectories."""

from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse
from pydantic import Field

from batteryland.api.deps import get_battery_analysis
from batteryland.api.schemas import Envelope, RequestModel
from batteryland.datasets.analysis.schemas import CycleSample, IncrementalCapacity
from batteryland.datasets.analysis.service import AnalysisService

router = APIRouter(prefix="/api/v1", tags=["battery-analysis"])


class JobCounters(RequestModel):
    total: int
    done: int
    up_to_date: int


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
    # Counters for the current or most recent index job; null before any job ran.
    job: JobCounters | None = None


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
    # Only present when the caller asks for max_points downsampling.
    max_points: int | None = None
    downsampled: bool | None = None
    original_count: int | None = None
    returned_count: int | None = None


class PointCounts(RequestModel):
    max_points: int
    downsampled: bool
    original_count: int
    returned_count: int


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
    # Only present when the caller asks for max_points downsampling.
    point_counts: PointCounts | None = None


class TrajectoryPage(RequestModel):
    items: list[TrajectoryItem]
    next_cursor: str | None
    # Only present when the caller asks for max_points downsampling.
    max_points: int | None = None


PENDING_RESPONSES: dict[int | str, dict[str, Any]] = {202: {"model": Envelope[AnalysisPending]}}


def _pending(status: Literal["queued", "running"], battery_id: str) -> JSONResponse:
    body = Envelope[AnalysisPending](data=AnalysisPending(status=status, battery_id=battery_id))
    return JSONResponse(status_code=202, content=body.model_dump(mode="json"))


@router.get("/batteries/analysis", response_model=Envelope[AnalysisIndexStatus])
def analysis_index(
    analysis: Annotated[AnalysisService, Depends(get_battery_analysis)],
) -> dict[str, Any]:
    return {"data": analysis.index_status()}


@router.get(
    "/batteries/{battery_id}/analysis",
    response_model=Envelope[BatteryAnalysisSummary],
    responses=PENDING_RESPONSES,
)
def battery_analysis(
    battery_id: UUID,
    analysis: Annotated[AnalysisService, Depends(get_battery_analysis)],
) -> Any:
    data = analysis.summary(str(battery_id))
    if data["status"] in {"queued", "running"}:
        return _pending(data["status"], data["battery_id"])
    return {"data": data}


@router.get(
    "/batteries/{battery_id}/cycles",
    response_model=Envelope[CyclePage],
    response_model_exclude_none=True,
    responses=PENDING_RESPONSES,
)
def battery_cycles(
    battery_id: UUID,
    analysis: Annotated[AnalysisService, Depends(get_battery_analysis)],
    start: int = Query(default=0, ge=0),
    end: int | None = Query(default=None, ge=0),
    max_points: int | None = Query(default=None, ge=2, le=100000),
) -> Any:
    state, page = analysis.cycles(str(battery_id), start, end, max_points)
    if state == "pending":
        return _pending(page["status"], page["battery_id"])
    return {"data": page}


@router.get(
    "/batteries/{battery_id}/cycles/{cycle}/samples",
    response_model=Envelope[CycleSample],
    responses=PENDING_RESPONSES,
)
def battery_cycle_samples(
    battery_id: UUID,
    cycle: int,
    analysis: Annotated[AnalysisService, Depends(get_battery_analysis)],
) -> Any:
    state, payload = analysis.samples(str(battery_id), cycle)
    if state == "pending":
        return _pending(payload["status"], payload["battery_id"])
    return {"data": payload}


@router.get(
    "/batteries/{battery_id}/cycles/{cycle}/incremental-capacity",
    response_model=Envelope[IncrementalCapacity],
    response_model_exclude_unset=True,
    responses=PENDING_RESPONSES,
)
def battery_incremental_capacity(
    battery_id: UUID,
    cycle: int,
    analysis: Annotated[AnalysisService, Depends(get_battery_analysis)],
    phase: Literal["charge", "discharge"] | None = None,
) -> Any:
    state, payload = analysis.incremental_capacity(str(battery_id), cycle, phase)
    if state == "pending":
        return _pending(payload["status"], payload["battery_id"])
    return {"data": payload}


@router.post("/batteries/trajectories", response_model=Envelope[TrajectoryPage])
def create_trajectories(
    analysis: Annotated[AnalysisService, Depends(get_battery_analysis)],
    body: TrajectoryWrite | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    max_points: int | None = Query(default=None, ge=2, le=100000),
) -> JSONResponse:
    """Start paging explicit batteries, or every ready analysis when ids are absent."""
    identities = [] if body is None else [str(battery_id) for battery_id in body.ids]
    # Skip a second pydantic pass over the full trajectory payload.
    return JSONResponse(
        content={"data": analysis.create_trajectory_page(identities, limit, max_points)}
    )


@router.get("/batteries/trajectories", response_model=Envelope[TrajectoryPage])
def trajectories(
    analysis: Annotated[AnalysisService, Depends(get_battery_analysis)],
    cursor: str | None = Query(default=None, min_length=1),
    limit: int = Query(default=50, ge=1, le=200),
    max_points: int | None = Query(default=None, ge=2, le=100000),
) -> JSONResponse:
    """Continue a trajectory page, or start over every ready analysis without a cursor."""
    if cursor is None:
        return JSONResponse(content={"data": analysis.default_trajectory_page(limit, max_points)})
    return JSONResponse(content={"data": analysis.trajectory_page(cursor, limit, max_points)})
