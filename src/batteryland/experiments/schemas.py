"""Public experiment response models."""

from typing import Literal

from batteryland.api.schemas import FederatedRoomStrategy
from batteryland.common.http import ExperimentSummary, RequestModel

__all__ = [
    "ExperimentStatus",
    "ExperimentSummary",
    "FederatedClient",
    "FederatedClientFinal",
    "FederatedClientRound",
    "FederatedDataset",
    "FederatedRoom",
    "FederatedRoomClient",
    "FederatedRoomRound",
    "FederatedRoomState",
    "FederatedRoomSummary",
]


class ExperimentStatus(RequestModel):
    id: str
    state: str
    revision: int
    resolved_device: str | None
    actual_device: str | None
    actual_gpu_uuid: str | None


class FederatedDataset(RequestModel):
    id: str
    version: int
    name: str


class FederatedClientRound(RequestModel):
    round: int
    samples: int | None
    loss: float | None
    validation: dict[str, float]
    test: dict[str, float]
    seconds: float | None


class FederatedClientFinal(RequestModel):
    round: int
    validation: dict[str, float]
    test: dict[str, float]


class FederatedClient(RequestModel):
    name: str
    dataset: FederatedDataset
    status: Literal["preparing", "joining", "training", "completed", "failed", "interrupted"]
    detail: str | None


class FederatedRoomClient(FederatedClient):
    samples: int | None
    final: FederatedClientFinal | None
    rounds: list[FederatedClientRound]


class FederatedRoomRound(RequestModel):
    round: int
    train: dict[str, float]
    validation: dict[str, float]
    test: dict[str, float]


class FederatedRoomState(RequestModel):
    id: str | None
    name: str
    status: Literal["creating", "waiting", "training", "completed", "failed", "interrupted"]
    strategy: FederatedRoomStrategy
    local_epochs: int
    joined: int
    expected_clients: int
    rounds: int
    completed_rounds: int
    error: str | None


class FederatedRoom(RequestModel):
    room: FederatedRoomState | None
    join_allowed: bool
    join_blocked_reason: str | None
    rounds: list[FederatedRoomRound]
    clients: list[FederatedRoomClient]


class FederatedRoomSummary(RequestModel):
    id: str
    name: str
    state: str
    phase: Literal["creating", "waiting", "training", "completed", "failed", "interrupted"] | None
    joined: int
    expected_clients: int
    rounds: int
    completed_rounds: int
    strategy: FederatedRoomStrategy
    local_epochs: int
    created_at: str
    error: str | None
