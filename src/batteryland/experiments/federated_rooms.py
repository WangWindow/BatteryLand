"""Create a federated room from a validated document and list the rooms.

A room is a validated federated experiment.  Creating one goes through the
ordinary validated-experiment create and submit services in one request, so the
receipt, document and queue semantics cannot drift.  A room created this way is
submitted only after the managed server is running because the room controller
needs its operator token when the scheduler starts the run.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Protocol

from batteryland.common.errors import DomainError
from batteryland.common.types import Record
from batteryland.experiments.federated_room_files import (
    read_status,
    room_directory,
    status_error,
    status_integer,
    status_phase,
)
from batteryland.experiments.service import ValidatedExperimentService
from batteryland.experiments.training.runs import TrainingRunService

SERVER_NOT_RUNNING_MESSAGE = "联邦服务端未启动：请先到 联邦学习 → 服务端 启动服务端"
LIST_PAGE_SIZE = 200


class ServerConnection(Protocol):
    def connection(self) -> tuple[str, str] | None: ...


def _integer(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return 0
    return value


class FederatedRoomService:
    """Create and list the platform's federated rooms."""

    def __init__(
        self,
        *,
        experiments: ValidatedExperimentService,
        training_runs: TrainingRunService,
        server: ServerConnection | None,
    ) -> None:
        self.experiments = experiments
        self.training_runs = training_runs
        self.server = server

    def create(
        self,
        name: str,
        config_text: str,
        split_text: str,
        split_id: str | None,
        split_version: int | None,
        receipt: Record,
        checkpoint_id: str | None = None,
    ) -> Record:
        """Create and submit one federated experiment, or change nothing."""
        if self.server is None or self.server.connection() is None:
            raise DomainError("provider_unavailable", SERVER_NOT_RUNNING_MESSAGE)
        if not self.experiments.is_federated_config(config_text):
            raise DomainError("invalid_input", "该实验不是联邦实验")
        created = self.experiments.create(
            name,
            config_text,
            split_text,
            split_id,
            split_version,
            receipt,
            checkpoint_id,
        )
        # A submit that fails leaves the created draft in place, exactly as the
        # two separate validated-experiment requests would.
        submitted = self.experiments.submit(created["id"])
        return self._summary(submitted)

    def list(self) -> Sequence[Record]:
        """Every federated experiment, newest first, with its controller state."""
        items: list[Record] = []
        page = 1
        while True:
            result = self.experiments.list({"federated": True}, page, LIST_PAGE_SIZE)
            page_items = result["items"]
            items.extend(page_items)
            if not page_items or len(items) >= result["total"]:
                break
            page += 1
        return [self._summary(self.experiments.get(item["id"])) for item in items]

    def _summary(self, experiment: Record) -> Record:
        settings = experiment.get("federated")
        settings = settings if isinstance(settings, dict) else {}
        strategy = settings.get("strategy")
        strategy = strategy if isinstance(strategy, dict) else {}
        name = strategy.get("name")
        parameters = strategy.get("parameters")
        directory = room_directory(self.training_runs, experiment["id"])
        status = read_status(directory) if directory is not None else None
        return {
            "id": experiment["id"],
            "name": experiment["name"],
            "state": experiment["state"],
            "phase": status_phase(status) if directory is not None else None,
            "joined": status_integer(status, "joined", 0),
            "expected_clients": status_integer(
                status, "expected_clients", _integer(settings.get("expected_clients"))
            ),
            "rounds": status_integer(status, "rounds", _integer(settings.get("rounds"))),
            "completed_rounds": status_integer(status, "completed_rounds", 0),
            "strategy": {
                "name": name if isinstance(name, str) else "",
                "parameters": parameters if isinstance(parameters, dict) else {},
            },
            "local_epochs": _integer(settings.get("local_epochs")),
            "created_at": experiment["created_at"],
            "error": status_error(status),
        }


__all__ = ["FederatedRoomService", "SERVER_NOT_RUNNING_MESSAGE"]
