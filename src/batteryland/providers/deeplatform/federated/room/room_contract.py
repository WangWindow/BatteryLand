"""Shared contract for the room controller's collaborators.

The controller remains the one supervised owner of a room run.  The validated
plan, the join request, the error hierarchy and the artefact names in this module
are the narrow vocabulary its preparation, model and result collaborators
exchange; runtime state, signals, secrets and the publication order stay in
:mod:`room_controller`.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from batteryland.providers.deeplatform.federated.config import RoomPlanConfig

ROOM_SIDECAR_NAME = "federated-room.json"
ROOM_RESULT_NAME = "federated-room-result.json"
METRICS_NAME = "metrics.jsonl"
BEST_RESULT_NAME = "best_result.json"
FEDERATED_CLIENTS_NAME = "federated_clients.json"
STATUS_NAME = "status.json"
CLIENT_SUMMARY_NAME = "federated-client.json"
LAST_WEIGHTS = Path("checkpoint") / "last" / "model.safetensors"


class RoomControllerError(Exception):
    """A room run failed before it could complete."""


class RoomPreparationError(RoomControllerError):
    """The prepared inputs cannot describe a room run."""


class RoomCreationError(RoomControllerError):
    """Room creation failed or its outcome is ambiguous and was not retried."""


class RoomRunError(RoomControllerError):
    """The room or one of its local clients failed after creation."""


class RoomInterrupted(RoomControllerError):
    """The controller received SIGINT or SIGTERM and must stop gracefully."""

    def __init__(self, signum: int) -> None:
        self.signum = signum
        super().__init__(f"Federated room run was interrupted by signal {signum}")


@dataclass(frozen=True, slots=True)
class RoomPlan:
    """Validated inputs for one unique room attempt."""

    plan: RoomPlanConfig
    config: dict[str, Any]
    experiment_id: str
    execution_id: str
    room_name: str


@dataclass(frozen=True, slots=True)
class JoinRequest:
    """One client directory that asked to join this exact room."""

    name: str
    directory: Path
    environment: dict[str, str] = field(default_factory=dict)
