"""Public experiment response models."""

from typing import Literal

from batteryland.common.http import ExperimentSummary, RequestModel

__all__ = [
    "ExperimentStatus",
    "ExperimentSummary",
    "FederatedClient",
    "FederatedDataset",
    "FederatedRoom",
    "FederatedRoomState",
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


class FederatedClient(RequestModel):
    name: str
    dataset: FederatedDataset
    status: Literal["preparing", "joining", "training", "completed", "failed", "interrupted"]
    detail: str | None


class FederatedRoomState(RequestModel):
    id: str | None
    status: Literal["creating", "waiting", "training", "completed", "failed", "interrupted"]
    joined: int
    expected_clients: int
    rounds: int
    completed_rounds: int
    error: str | None


class FederatedRoom(RequestModel):
    room: FederatedRoomState | None
    join_allowed: bool
    join_blocked_reason: str | None
    clients: list[FederatedClient]
