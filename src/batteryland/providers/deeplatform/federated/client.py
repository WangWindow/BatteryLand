"""The real federated client task and its DeepPlatform local worker.

``FederatedClientTask`` is installed under the ordinary federated task type
when the runner starts in client mode.  It builds one :class:`LocalWorker` for
the client named on the command line and lets :class:`FederatedSession` join a
remote room, poll for permits, train locally and upload updates.  The same
``Frame`` pipeline still builds the model, optimizer, scheduler, loss and data
factory from ``config.yaml``; only the round loop moves to the server.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from batteryland.providers.deeplatform.federated.base import (
    FederatedRun,
    LocalTrainer,
    build_train_loader,
    optimizer_learning_rate,
)
from batteryland.providers.deeplatform.federated.config import ClientSpec
from batteryland.providers.deeplatform.federated.connection import (
    current as current_connection,
)
from batteryland_federated.client.session import (
    FederatedSession,
    RoundRecord,
    SessionOutcome,
)
from batteryland_federated.client.summary import SUMMARY_FILE, write_summary
from batteryland_federated.contract import (
    LocalObjective,
    LocalTrainingResult,
    Parameters,
    Record,
)
from batteryland_federated.signature import signature


class FederatedClientFailure(RuntimeError):
    """The room stopped without completing; the runner must exit non-zero."""


class LocalWorker:
    """Local training for exactly one client split of a federated run.

    The worker is the only part of the federated client library that knows the
    framework: it owns the model and loader, exposes the model signature for
    the join check and runs the shared :class:`LocalTrainer` loop.
    """

    def __init__(
        self,
        context: Any,
        config: Record,
        client: ClientSpec,
        loader: Any,
    ) -> None:
        self.context = context
        self.config = config
        self._client = client
        self.loader = loader
        self._global: Parameters = {}
        self._local_learning_rate = optimizer_learning_rate(config)

    @property
    def name(self) -> str:
        """The client name this worker joined the room with."""
        return self._client.name

    @property
    def local_learning_rate(self) -> float | None:
        """The configured local optimizer learning rate, when one is declared."""
        return self._local_learning_rate

    def signature(self) -> Record:
        """Return the model signature derived from the framework state dict."""
        return signature(self.context.model.state_dict())

    def start_round(self, global_parameters: Parameters) -> None:
        """Place the round's global parameters on the device for the objective."""
        device = self.context.accelerator.device
        self._global = {
            parameter: value.to(device) for parameter, value in global_parameters.items()
        }

    def train(
        self,
        objective: LocalObjective | None,
        local_epochs: int,
    ) -> LocalTrainingResult:
        """Train locally for the requested number of epochs."""
        if not self._global:
            raise ValueError("start_round must run before local training")
        trainer = LocalTrainer(
            self.context,
            self.name,
            self.loader,
            self._global,
        )
        return trainer.train(objective, local_epochs)


class FederatedClientTask(FederatedRun):
    """Join a room as one federated client and train until it ends.

    The run directory and ``config.yaml`` come from the platform exactly as for
    the in-process federated task.  The client name, server URL, room id and
    join secret come from the runner's client mode, which activates one
    :class:`ClientConnection` before ``Frame.run_prepared`` builds this task.
    """

    def run(self) -> None:
        self._require_task_type()
        connection = current_connection()
        client = self._client_spec(connection.client)
        context = self.context
        model = context.model
        model.to(context.accelerator.device)
        loader = build_train_loader(context, self.config, client.split_file)
        worker = LocalWorker(context, self.config, client, loader)
        session = FederatedSession(
            base_url=connection.server,
            room_id=connection.room,
            join_secret=connection.join_secret,
            worker=worker,
            strategy_config={"framework": self.config},
            on_round=self._report_round,
        )
        context.accelerator.print(
            f"Joining federated room {connection.room} as client {connection.client} "
            f"at {connection.server}"
        )
        try:
            outcome = asyncio.run(session.run())
        except Exception as exc:
            write_summary(
                Path(self.path) / SUMMARY_FILE,
                SessionOutcome(
                    "failed",
                    failure="error",
                    detail=f"{type(exc).__name__}: {exc}",
                    rounds=tuple(session.rounds),
                ),
                client=connection.client,
                room=connection.room,
            )
            raise
        write_summary(
            Path(self.path) / SUMMARY_FILE,
            outcome,
            client=connection.client,
            room=connection.room,
        )
        if outcome.status != "completed":
            raise FederatedClientFailure(
                f"Federated room {connection.room} ended with {outcome.failure or 'failure'}: "
                f"{outcome.detail}".rstrip()
            )
        context.accelerator.print(
            f"Federated client {connection.client} completed "
            f"{len(outcome.rounds)} round(s); best round={outcome.best_round}"
        )

    def _client_spec(self, name: str) -> ClientSpec:
        for client in self.federated.clients:
            if client.name == name:
                return client
        available = ", ".join(client.name for client in self.federated.clients)
        raise ValueError(
            f"Client {name!r} is not declared in federated.json (available: {available})"
        )

    def _report_round(self, record: RoundRecord) -> None:
        loss = record.metrics.get("loss")
        if isinstance(loss, bool) or not isinstance(loss, (int, float)):
            loss_text = "n/a"
        else:
            loss_text = f"{float(loss):.6f}"
        self.context.accelerator.print(
            f"Federated client round {record.round}: samples={record.samples} "
            f"loss={loss_text} time={record.seconds:.3f}s"
        )
