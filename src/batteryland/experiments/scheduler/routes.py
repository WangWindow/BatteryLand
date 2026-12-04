"""Public queue, node resources, and status for the in-process scheduler."""

from typing import Annotated, Any, cast

from fastapi import APIRouter, Depends, Request

from batteryland.api.schemas import Envelope, RequestModel
from batteryland.container import Container
from batteryland.experiments.schemas import ExperimentSummary
from batteryland.experiments.validated import ValidatedExperimentService

router = APIRouter(prefix="/api/v1/scheduler", tags=["scheduler"])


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


def service(request: Request) -> ValidatedExperimentService:
    return cast(Container, request.app.state.container).validated_experiments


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
    container = cast(Container, request.app.state.container)
    return {"data": container.scheduler_state.nodes()}
