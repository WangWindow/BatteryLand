"""Create and list federated rooms as first-class platform objects."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request

from batteryland.api.deps import get_container
from batteryland.api.schemas import Envelope
from batteryland.experiments.federated_rooms import FederatedRoomService
from batteryland.experiments.routes import ValidatedExperimentWrite
from batteryland.experiments.schemas import FederatedRoomSummary

router = APIRouter(prefix="/federated", tags=["federated rooms"])


def get_federated_rooms(request: Request) -> FederatedRoomService:
    container = get_container(request)
    return FederatedRoomService(
        experiments=container.validated_experiments,
        training_runs=container.training_runs,
        server=container.federated_server_process,
    )


@router.post("/rooms", status_code=202, response_model=Envelope[FederatedRoomSummary])
def create_room(
    body: ValidatedExperimentWrite,
    rooms: Annotated[FederatedRoomService, Depends(get_federated_rooms)],
) -> dict[str, Any]:
    """Create and submit one federated experiment, then answer its room summary."""
    return {
        "data": rooms.create(
            body.name,
            body.config_text,
            body.split_text,
            body.split_id,
            body.split_version,
            body.receipt,
            str(body.checkpoint_id) if body.checkpoint_id else None,
        )
    }


@router.get("/rooms", response_model=Envelope[list[FederatedRoomSummary]])
def list_rooms(
    rooms: Annotated[FederatedRoomService, Depends(get_federated_rooms)],
) -> dict[str, Any]:
    """Every federated experiment, newest first."""
    return {"data": rooms.list()}
