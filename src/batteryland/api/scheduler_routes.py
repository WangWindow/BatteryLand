"""HTTP edge for the scheduler: queue, node resources and persisted jobs."""

from typing import Annotated, Any, Literal, cast
from uuid import UUID

from fastapi import APIRouter, Depends, Request

from batteryland.analysis.runs.service import AnalysisRunService
from batteryland.api.schemas import Envelope, RequestModel
from batteryland.audit.service import OperationLogService
from batteryland.common.errors import DomainError
from batteryland.container import Container
from batteryland.experiments.schemas import ExperimentSummary
from batteryland.experiments.validated import ValidatedExperimentService
from batteryland.scheduler.contract import (
    LIVE_JOB_STATES,
    TERMINAL_JOB_STATES,
    JobRecord,
)
from batteryland.scheduler.contract import (
    JobProgress as ProgressRecord,
)
from batteryland.scheduler.core import SchedulerCore

router = APIRouter(prefix="/api/v1/scheduler", tags=["scheduler"])
jobs_router = APIRouter(prefix="/api/v1", tags=["scheduler"])

ACTIVE_JOB_STATES = {
    "starting",
    "running",
    "pausing",
    "stopping",
    "needs_reconciliation",
}
ANALYSIS_NAME = "建立分析索引"
REBUILD_ANALYSIS_NAME = "重建分析索引"


class Queue(RequestModel):
    waiting: list[ExperimentSummary]
    active: list[ExperimentSummary]
    dispatch_paused: bool
    reason: str | None


class SchedulerStatus(RequestModel):
    enabled: bool
    node_id: str | None
    last_action: str | None
    reason: str | None


class SchedulerNode(RequestModel):
    id: str
    last_seen_at: str
    resources: dict[str, Any]


class JobProgress(RequestModel):
    analyzed: int
    failed: int
    pending: int
    total: int
    job_total: int = 0
    job_done: int = 0
    unit: str | None = None


class SchedulerJob(RequestModel):
    id: str
    kind: Literal["train", "analysis_index"]
    name: str
    state: str
    force: bool = False
    requested_device: str | None
    assigned_device: str | None
    created_at: str
    started_at: str | None
    finished_at: str | None
    progress: JobProgress | None
    error: str | None
    experiment_id: str | None


class AnalysisIndexRequest(RequestModel):
    source_ids: list[UUID] | None = None
    force: bool = False


class ClearJobsRequest(RequestModel):
    category: Literal["finished", "abnormal"]


class ClearJobsResult(RequestModel):
    category: Literal["finished", "abnormal"]
    train: int
    analysis_index: int
    total: int


def service(request: Request) -> ValidatedExperimentService:
    return cast(ValidatedExperimentService, request.app.state.container.validated_experiments)


def _operations(request: Request) -> OperationLogService:
    return cast(Container, request.app.state.container).operation_logs


def _core(request: Request) -> SchedulerCore:
    return cast(SchedulerCore, request.app.state.scheduler_core)


def _runs(request: Request) -> AnalysisRunService:
    return cast(Container, request.app.state.container).analysis_runs


def _progress(record: ProgressRecord | None) -> dict[str, int] | None:
    if record is None:
        return None
    return record.to_record()


def _analysis_job(record: JobRecord, scheduler: SchedulerCore) -> dict[str, Any]:
    progress = record.progress
    if record.state in LIVE_JOB_STATES:
        live = scheduler.progress(record)
        if live is not None:
            progress = live
    return {
        "id": record.id,
        "kind": "analysis_index",
        "name": (REBUILD_ANALYSIS_NAME if record.payload.get("force") else ANALYSIS_NAME),
        "state": record.state,
        "force": bool(record.payload.get("force")),
        "requested_device": "cpu",
        "assigned_device": "cpu",
        "created_at": record.created_at,
        "started_at": record.started_at,
        "finished_at": record.finished_at,
        "progress": _progress(progress),
        "error": record.error,
        "experiment_id": None,
    }


def _train_job(record: JobRecord, scheduler: SchedulerCore) -> dict[str, Any]:
    progress = record.progress
    if record.state not in {"queued", "paused"}:
        live = scheduler.progress(record)
        if live is not None:
            progress = live
    return {
        "id": record.id,
        "kind": "train",
        "name": record.name,
        "state": record.state,
        "requested_device": record.requested_device,
        "assigned_device": record.assigned_device,
        "created_at": record.created_at,
        "started_at": record.started_at,
        "finished_at": record.finished_at,
        "progress": _progress(progress),
        "error": record.error,
        "experiment_id": record.id,
    }


@router.get("/queue", response_model=Envelope[Queue])
def queue(workflow: Annotated[ValidatedExperimentService, Depends(service)]) -> dict[str, Any]:
    return {"data": workflow.queue()}


@router.get("/status", response_model=Envelope[SchedulerStatus])
def scheduler_status(request: Request) -> dict[str, Any]:
    scheduler = getattr(request.app.state, "scheduler", None)
    return {
        "data": {
            "enabled": scheduler is not None,
            "node_id": scheduler.node_id if scheduler else None,
            "last_action": scheduler.last_action if scheduler else None,
            "reason": scheduler.last_reason if scheduler else None,
        }
    }


@router.get("/resources", response_model=Envelope[list[SchedulerNode]])
def scheduler_resources(request: Request) -> dict[str, Any]:
    return {"data": _core(request).resources()}


@router.get("/jobs", response_model=Envelope[list[SchedulerJob]])
def scheduler_jobs(request: Request) -> dict[str, Any]:
    scheduler = _core(request)
    waiting: list[tuple[int, dict[str, Any]]] = []
    active: list[tuple[int, dict[str, Any]]] = []
    finished: list[dict[str, Any]] = []
    for record in scheduler.jobs():
        if record.kind == "train":
            job = _train_job(record, scheduler)
        else:
            job = _analysis_job(record, scheduler)
        order = record.request.queue_order
        if record.state in {"queued", "paused"}:
            waiting.append((order, job))
        elif record.state in ACTIVE_JOB_STATES:
            active.append((order, job))
        else:
            finished.append(job)
    waiting.sort(key=lambda item: item[0])
    active.sort(key=lambda item: item[0])
    finished.sort(key=lambda job: job["finished_at"] or job["created_at"], reverse=True)
    return {
        "data": [job for _, job in waiting] + [job for _, job in active] + finished,
    }


@jobs_router.post(
    "/jobs/analysis-index",
    response_model=Envelope[SchedulerJob],
    status_code=202,
)
def start_analysis_index_job(
    request: Request,
    body: AnalysisIndexRequest | None = None,
) -> dict[str, Any]:
    scheduler = _core(request)
    source_ids = None
    force = False
    if body is not None:
        force = body.force
        if body.source_ids is not None:
            source_ids = [str(source_id) for source_id in body.source_ids]
    row = scheduler.submit(
        "analysis_index",
        {"source_ids": source_ids, "force": force},
        requested_device="cpu",
        min_free_bytes=0,
    )
    _runs(request).record_battery_index(row.id, force=force, source_ids=source_ids)
    name = REBUILD_ANALYSIS_NAME if force else ANALYSIS_NAME
    _operations(request).record(
        category="scheduler",
        action="启动分析索引",
        target_kind="analysis_index",
        target_id=row.id,
        target_name=name,
        summary=f"启动{name}",
        detail={
            "force": force,
            "source_count": len(source_ids) if source_ids is not None else None,
        },
    )
    return {"data": _analysis_job(row, scheduler)}


@jobs_router.post(
    "/jobs/analysis-index/{job_id}/pause",
    response_model=Envelope[SchedulerJob],
)
def pause_analysis_index_job(job_id: str, request: Request) -> dict[str, Any]:
    scheduler = _core(request)
    row = scheduler.job(job_id)
    if row.state in TERMINAL_JOB_STATES:
        raise DomainError("conflict", "A finished job cannot be paused")
    if row.state != "paused":
        row = scheduler.pause_job(job_id)
    return {"data": _analysis_job(row, scheduler)}


@jobs_router.post(
    "/jobs/analysis-index/{job_id}/resume",
    response_model=Envelope[SchedulerJob],
)
def resume_analysis_index_job(job_id: str, request: Request) -> dict[str, Any]:
    scheduler = _core(request)
    row = scheduler.job(job_id)
    if row.state in TERMINAL_JOB_STATES:
        raise DomainError("conflict", "A finished job cannot be resumed")
    if row.state == "paused":
        row = scheduler.resume_job(job_id)
    return {"data": _analysis_job(row, scheduler)}


@jobs_router.post(
    "/jobs/analysis-index/{job_id}/cancel",
    response_model=Envelope[SchedulerJob],
)
def cancel_analysis_index_job(job_id: str, request: Request) -> dict[str, Any]:
    scheduler = _core(request)
    row = scheduler.job(job_id)
    if row.state not in TERMINAL_JOB_STATES:
        previous = row.state
        force = bool(row.payload.get("force"))
        row = scheduler.cancel_job(job_id)
        name = REBUILD_ANALYSIS_NAME if force else ANALYSIS_NAME
        _operations(request).record(
            category="scheduler",
            action="取消分析索引",
            target_kind="analysis_index",
            target_id=job_id,
            target_name=name,
            summary=f"取消{name}",
            detail={"previous_state": previous},
        )
    return {"data": _analysis_job(row, scheduler)}


@router.post(
    "/jobs/clear",
    response_model=Envelope[ClearJobsResult],
)
def clear_scheduler_jobs(body: ClearJobsRequest, request: Request) -> dict[str, Any]:
    counts = _core(request).clear_jobs(body.category)
    total = counts["train"] + counts["analysis_index"]
    label = "已完成" if body.category == "finished" else "异常"
    _operations(request).record(
        category="scheduler",
        action="清理任务队列",
        target_kind="scheduler_jobs",
        target_name="任务队列",
        summary=f"清理{label}任务 {total} 个",
        detail={"category": body.category, **counts},
    )
    return {"data": {"category": body.category, **counts, "total": total}}
