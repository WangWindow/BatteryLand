"""HTTP controls for the platform-managed federated server.

The response shapes are a contract with the 联邦学习 → 服务端 page: keep field
names and meanings stable.  ``POST`` controls answer ``202`` once the blocking
start or stop has settled, so the caller always receives the resulting status.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends
from pydantic import Field

from batteryland.api.deps import get_federated_server
from batteryland.api.schemas import Envelope, RequestModel
from batteryland.federated_server.service import FederatedServerService, FederatedServerView

router = APIRouter(prefix="/federated/server", tags=["federated server"])


class FederatedRoomFailure(RequestModel):
    reason: Literal["join_timeout", "too_few_updates", "aborted", "error"]
    detail: str


class FederatedServerRoomSummary(RequestModel):
    room_id: str
    name: str
    status: Literal["waiting", "training", "completed", "failed"]
    round: int
    rounds: int
    expected_clients: int
    joined: int
    best_round: int | None
    failure: FederatedRoomFailure | None


class FederatedServerStrategy(RequestModel):
    name: str = Field(min_length=1)
    description: str


class FederatedServerStatus(RequestModel):
    status: Literal["stopped", "starting", "running", "failed"]
    url: str | None
    error: str | None
    rooms: list[FederatedServerRoomSummary]
    strategies: list[FederatedServerStrategy]


def _status(view: FederatedServerView) -> dict[str, Any]:
    return {
        "status": view.state,
        "url": view.url,
        "error": view.error,
        "rooms": [
            {
                "room_id": room.room_id,
                "name": room.name,
                "status": room.status,
                "round": room.round,
                "rounds": room.rounds,
                "expected_clients": room.expected_clients,
                "joined": room.joined,
                "best_round": room.best_round,
                "failure": (
                    None
                    if room.failure_reason is None
                    else {"reason": room.failure_reason, "detail": room.failure_detail or ""}
                ),
            }
            for room in view.rooms
        ],
        "strategies": [
            {"name": strategy.name, "description": strategy.description}
            for strategy in view.strategies
        ],
    }


@router.get("", response_model=Envelope[FederatedServerStatus])
def server_status(
    server: Annotated[FederatedServerService, Depends(get_federated_server)],
) -> dict[str, Any]:
    """Report the managed process and its rooms."""
    return {"data": _status(server.status())}


@router.post("/start", status_code=202, response_model=Envelope[FederatedServerStatus])
def start_server(
    server: Annotated[FederatedServerService, Depends(get_federated_server)],
) -> dict[str, Any]:
    """Start the server and answer once it runs or has failed."""
    server.start()
    return {"data": _status(server.status())}


@router.post("/stop", status_code=202, response_model=Envelope[FederatedServerStatus])
def stop_server(
    server: Annotated[FederatedServerService, Depends(get_federated_server)],
) -> dict[str, Any]:
    """Stop the server and answer once its process group is gone."""
    server.stop()
    return {"data": _status(server.status())}
