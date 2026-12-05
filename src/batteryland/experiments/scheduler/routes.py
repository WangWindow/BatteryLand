"""Public queue, job and resource views for the in-process scheduler."""

from typing import Annotated, Any, Literal, cast
from uuid import UUID

from fastapi import APIRouter, Depends, Request

from batteryland.api.schemas import Envelope, RequestModel
from batteryland.common.errors import DomainError
from batteryland.container import Container
from batteryland.experiments.scheduler.contracts import LIVE_JOB_STATES, TERMINAL_JOB_STATES
from batteryland.experiments.schemas import ExperimentSummary
from batteryland.experiments.states import ACTIVE_STATES
from batteryland.experiments.validated import ValidatedExperimentService

router = APIRouter(prefix="/api/v1/scheduler", tags=["scheduler"])
jobs_router = APIRouter(prefix="/api/v1", tags=["scheduler"])

TRAIN_JOB_STATES = {
    "queued",
    "starting",
    "running",
    "stopping",
    "needs_reconciliation",
    "succeeded",
    "failed",
    "stopped",
    "cancelled",
}
ANALYSIS_ACTIVE_STATES = {"starting", "running", "pausing"}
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


def service(request: Request) -> ValidatedExperimentService:
    return cast(Container, request.app.state.container).validated_experiments


def _container(request: Request) -> Container:
    return cast(Container, request.app.state.container)


def _progress(status: dict[str, Any]) -> dict[str, int]:
    job = status.get("job") or {}
    return {
        "analyzed": status["analyzed"],
        "failed": status["failed"],
        "pending": status["pending"],
        "total": status["total"],
        "job_total": job.get("total", 0),
        "job_done": job.get("done", 0),
    }


def _analysis_job(row: dict[str, Any], container: Container) -> dict[str, Any]:
    progress = row.get("progress")
    if row["state"] in LIVE_JOB_STATES:
        progress = _progress(container.battery_analysis.index_status())
    return {
        "id": row["id"],
        "kind": "analysis_index",
        "name": REBUILD_ANALYSIS_NAME if row.get("force") else ANALYSIS_NAME,
        "state": row["state"],
        "force": bool(row.get("force")),
        "requested_device": "cpu",
        "assigned_device": "cpu",
        "created_at": row["created_at"],
        "started_at": row["started_at"],
        "finished_at": row["finished_at"],
        "progress": progress,
        "error": row["error"],
        "experiment_id": None,
    }


def _train_job(record: dict[str, Any]) -> dict[str, Any]:
    execution = record.get("execution") or {}
    error = execution.get("error")
    if isinstance(error, dict):
        error = error.get("message") or error.get("error")
    return {
        "id": record["id"],
        "kind": "train",
        "name": record["name"],
        "state": record["state"],
        "requested_device": record.get("requested_device"),
        "assigned_device": record.get("effective_device"),
        "created_at": record["created_at"],
        "started_at": execution.get("started_at"),
        "finished_at": execution.get("finished_at"),
        "progress": None,
        "error": error,
        "experiment_id": record["id"],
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
    container = _container(request)
    occupancy = container.scheduler_state.occupancy()
    nodes = container.scheduler_state.nodes()
    for node in nodes:
        resources = dict(node.get("resources") or {})
        gpus = []
        for gpu in resources.get("gpus") or []:
            item = dict(gpu)
            device = f"cuda:{item.get('cuda_index')}"
            item["slots_total"] = container.settings.max_jobs_per_gpu
            item["slots_used"] = occupancy.get(device, 0)
            gpus.append(item)
        resources["gpus"] = gpus
        node["resources"] = resources
    return {"data": nodes}


@router.get("/jobs", response_model=Envelope[list[SchedulerJob]])
def scheduler_jobs(request: Request) -> dict[str, Any]:
    container = _container(request)
    waiting: list[tuple[float, dict[str, Any]]] = []
    active: list[tuple[float, dict[str, Any]]] = []
    finished: list[dict[str, Any]] = []
    for record in container.validated_experiments.executions(TRAIN_JOB_STATES):
        job = _train_job(record)
        queue_order = float((record.get("execution") or {}).get("queue_order") or 0)
        if record["state"] == "queued":
            waiting.append((queue_order, job))
        elif record["state"] in ACTIVE_STATES:
            active.append((queue_order, job))
        else:
            finished.append(job)
    for row in container.scheduler_state.jobs():
        job = _analysis_job(row, container)
        if row["state"] in {"queued", "paused"}:
            waiting.append((float("inf"), job))
        elif row["state"] in ANALYSIS_ACTIVE_STATES:
            active.append((float("inf"), job))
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
    container = _container(request)
    source_ids = None
    force = False
    if body is not None:
        force = body.force
        if body.source_ids is not None:
            source_ids = [str(source_id) for source_id in body.source_ids]
    row, _ = container.scheduler_state.start_analysis_index(source_ids, force)
    return {"data": _analysis_job(row, container)}


@jobs_router.post(
    "/jobs/analysis-index/{job_id}/pause",
    response_model=Envelope[SchedulerJob],
)
def pause_analysis_index_job(job_id: str, request: Request) -> dict[str, Any]:
    container = _container(request)
    row = container.scheduler_state.job(job_id)
    if row["state"] in TERMINAL_JOB_STATES:
        raise DomainError("conflict", "A finished job cannot be paused")
    if row["state"] != "paused":
        container.battery_analysis.pause()
        row = container.scheduler_state.update_job(job_id, "paused", {"error": None})
    return {"data": _analysis_job(row, container)}


@jobs_router.post(
    "/jobs/analysis-index/{job_id}/resume",
    response_model=Envelope[SchedulerJob],
)
def resume_analysis_index_job(job_id: str, request: Request) -> dict[str, Any]:
    container = _container(request)
    row = container.scheduler_state.job(job_id)
    if row["state"] in TERMINAL_JOB_STATES:
        raise DomainError("conflict", "A finished job cannot be resumed")
    if row["state"] == "paused":
        container.battery_analysis.resume()
        row = container.scheduler_state.update_job(job_id, "queued", {"error": None})
    return {"data": _analysis_job(row, container)}


@jobs_router.post(
    "/jobs/analysis-index/{job_id}/cancel",
    response_model=Envelope[SchedulerJob],
)
def cancel_analysis_index_job(job_id: str, request: Request) -> dict[str, Any]:
    container = _container(request)
    row = container.scheduler_state.job(job_id)
    if row["state"] not in TERMINAL_JOB_STATES:
        progress = _progress(container.battery_analysis.index_status())
        container.battery_analysis.cancel_index()
        row = container.scheduler_state.update_job(
            job_id, "cancelled", {"progress": progress, "error": None}
        )
    return {"data": _analysis_job(row, container)}
