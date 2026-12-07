"""HTTP edge for the scheduler: queue, node resources and persisted jobs."""

from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends

from batteryland.analysis.runs.index_jobs import AnalysisIndexService
from batteryland.api.deps import (
    get_analysis_index,
    get_live_scheduler,
    get_operation_logs,
    get_scheduler_core,
    get_validated_experiments,
)
from batteryland.api.schemas import Envelope, RequestModel
from batteryland.audit.record import OperationLogEntry
from batteryland.audit.service import OperationLogService
from batteryland.experiments.schemas import ExperimentSummary
from batteryland.experiments.validated import ValidatedExperimentService
from batteryland.scheduler.core import SchedulerCore
from batteryland.scheduler.states import ACTIVE_JOB_VIEW_STATES

router = APIRouter(prefix="/api/v1/scheduler", tags=["scheduler"])
jobs_router = APIRouter(prefix="/api/v1", tags=["scheduler"])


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


@router.get("/queue", response_model=Envelope[Queue])
def queue(
    workflow: Annotated[ValidatedExperimentService, Depends(get_validated_experiments)],
) -> dict[str, Any]:
    return {"data": workflow.queue()}


@router.get("/status", response_model=Envelope[SchedulerStatus])
def scheduler_status(
    scheduler: Annotated[SchedulerCore | None, Depends(get_live_scheduler)],
) -> dict[str, Any]:
    return {
        "data": {
            "enabled": scheduler is not None,
            "node_id": scheduler.node_id if scheduler else None,
            "last_action": scheduler.last_action if scheduler else None,
            "reason": scheduler.last_reason if scheduler else None,
        }
    }


@router.get("/resources", response_model=Envelope[list[SchedulerNode]])
def scheduler_resources(
    scheduler: Annotated[SchedulerCore, Depends(get_scheduler_core)],
) -> dict[str, Any]:
    return {"data": scheduler.resources()}


@router.get("/jobs", response_model=Envelope[list[SchedulerJob]])
def scheduler_jobs(
    scheduler: Annotated[SchedulerCore, Depends(get_scheduler_core)],
) -> dict[str, Any]:
    waiting: list[tuple[int, dict[str, Any]]] = []
    active: list[tuple[int, dict[str, Any]]] = []
    finished: list[dict[str, Any]] = []
    for record in scheduler.jobs():
        job = scheduler.job_view(record)
        order = record.request.queue_order
        if record.state in {"queued", "paused"}:
            waiting.append((order, job))
        elif record.state in ACTIVE_JOB_VIEW_STATES:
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
    indexes: Annotated[AnalysisIndexService, Depends(get_analysis_index)],
    scheduler: Annotated[SchedulerCore, Depends(get_scheduler_core)],
    body: AnalysisIndexRequest | None = None,
) -> dict[str, Any]:
    source_ids = None
    force = False
    if body is not None:
        force = body.force
        if body.source_ids is not None:
            source_ids = [str(source_id) for source_id in body.source_ids]
    row = indexes.start(source_ids=source_ids, force=force)
    return {"data": scheduler.job_view(row)}


@jobs_router.post(
    "/jobs/analysis-index/{job_id}/pause",
    response_model=Envelope[SchedulerJob],
)
def pause_analysis_index_job(
    job_id: str,
    indexes: Annotated[AnalysisIndexService, Depends(get_analysis_index)],
    scheduler: Annotated[SchedulerCore, Depends(get_scheduler_core)],
) -> dict[str, Any]:
    return {"data": scheduler.job_view(indexes.pause(job_id))}


@jobs_router.post(
    "/jobs/analysis-index/{job_id}/resume",
    response_model=Envelope[SchedulerJob],
)
def resume_analysis_index_job(
    job_id: str,
    indexes: Annotated[AnalysisIndexService, Depends(get_analysis_index)],
    scheduler: Annotated[SchedulerCore, Depends(get_scheduler_core)],
) -> dict[str, Any]:
    return {"data": scheduler.job_view(indexes.resume(job_id))}


@jobs_router.post(
    "/jobs/analysis-index/{job_id}/cancel",
    response_model=Envelope[SchedulerJob],
)
def cancel_analysis_index_job(
    job_id: str,
    indexes: Annotated[AnalysisIndexService, Depends(get_analysis_index)],
    scheduler: Annotated[SchedulerCore, Depends(get_scheduler_core)],
) -> dict[str, Any]:
    return {"data": scheduler.job_view(indexes.cancel(job_id))}


@router.post(
    "/jobs/clear",
    response_model=Envelope[ClearJobsResult],
)
def clear_scheduler_jobs(
    body: ClearJobsRequest,
    scheduler: Annotated[SchedulerCore, Depends(get_scheduler_core)],
    operations: Annotated[OperationLogService, Depends(get_operation_logs)],
) -> dict[str, Any]:
    counts = scheduler.clear_jobs(body.category)
    total = counts["train"] + counts["analysis_index"]
    label = "已完成" if body.category == "finished" else "异常"
    operations.record(
        OperationLogEntry(
            category="scheduler",
            action="清理任务队列",
            target_kind="scheduler_jobs",
            target_name="任务队列",
            summary=f"清理{label}任务 {total} 个",
            detail={"category": body.category, **counts},
        )
    )
    return {"data": {"category": body.category, **counts, "total": total}}
