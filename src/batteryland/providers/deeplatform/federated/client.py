"""The real federated client task and its DeepPlatform local worker.

``FederatedClientTask`` is installed under the ordinary federated task type
when the runner starts in client mode.  It reads the client contract from its
own run directory, builds the private train, validation and test loaders from
the contract's split file, and lets :class:`FederatedSession` join a remote
room, poll for permits, train locally, upload updates and evaluate the final
global model.  The same ``Frame`` pipeline still builds the model, optimizer,
scheduler, loss and data factory from ``config.yaml``; only the round loop moves
to the server.
"""

from __future__ import annotations

import asyncio
import math
import re
from pathlib import Path
from typing import Any

from batteryland.providers.deeplatform.federated.base import (
    ClientContract,
    ClientData,
    FederatedRun,
    LocalTrainer,
    build_client_data,
    optimizer_learning_rate,
    write_client_scalers,
)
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

_METRIC_NAME = re.compile(r"[A-Za-z0-9_.-]+")


class FederatedClientFailure(RuntimeError):
    """The room stopped without completing; the runner must exit non-zero."""


class LocalWorker:
    """Local training for exactly one client split of a federated run.

    The worker is the only part of the federated client that knows the
    framework: it owns the model and loaders, exposes the model signature for
    the join check, evaluates the round's global model on the client's own
    validation and test lists, and runs the shared :class:`LocalTrainer` loop.
    """

    def __init__(
        self,
        context: Any,
        config: Record,
        contract: ClientContract,
        data: ClientData,
    ) -> None:
        self.context = context
        self.config = config
        self._contract = contract
        self.data = data
        self._global: Parameters = {}
        self._round_evaluation: dict[str, float] = {}
        self._local_learning_rate = optimizer_learning_rate(config)

    @property
    def name(self) -> str:
        """The client name this worker joined the room with."""
        return self._contract.name

    @property
    def local_learning_rate(self) -> float | None:
        """The configured local optimizer learning rate, when one is declared."""
        return self._local_learning_rate

    def signature(self) -> Record:
        """Return the model signature derived from the framework state dict."""
        return signature(self.context.model.state_dict())

    def start_round(self, global_parameters: Parameters) -> None:
        """Load the round's global parameters and evaluate them locally."""
        device = self.context.accelerator.device
        self._global = {
            parameter: _on_device(value, device) for parameter, value in global_parameters.items()
        }
        self._round_evaluation = self._evaluate(global_parameters)

    def train(
        self,
        objective: LocalObjective | None,
        local_epochs: int,
    ) -> LocalTrainingResult:
        """Train locally and report the loss plus this round's evaluation."""
        if not self._global:
            raise ValueError("start_round must run before local training")
        trainer = LocalTrainer(
            self.context,
            self.name,
            self.data.train_loader,
            self._global,
        )
        result = trainer.train(objective, local_epochs)
        metrics = dict(result.metrics)
        metrics.update(self._round_evaluation)
        return LocalTrainingResult(
            parameters=result.parameters,
            samples=result.samples,
            metrics=metrics,
        )

    def final_eval(self, parameters: Parameters) -> dict[str, float]:
        """Evaluate the final global model on this client's own stages."""
        return self._evaluate(parameters)

    def _evaluate(self, parameters: Parameters) -> dict[str, float]:
        context = self.context
        model = context.model
        device = context.accelerator.device
        model.to(device)
        model.load_state_dict(
            {name: _on_device(value, device) for name, value in parameters.items()}
        )
        evaluation: dict[str, float] = {}
        validator = getattr(context, "validate", None)
        if validator is None:
            # The config declares no validate component: nothing measures the
            # model locally, so the client reports no evaluation figures.
            return evaluation
        for stage, stage_data in (("val", self.data.validation), ("test", self.data.test)):
            if stage_data is None:
                continue
            raw = validator.validate(
                context.accelerator,
                model,
                stage_data.data,
                stage_data.loader,
                compute_seen_unseen=False,
            )
            for name, value in _finite_metrics(raw).items():
                evaluation[f"{stage}_{name}"] = value
        return evaluation


def _on_device(value: Any, device: Any) -> Any:
    move = getattr(value, "to", None)
    return move(device) if callable(move) else value


def _finite_metrics(raw: Any) -> dict[str, float]:
    if not isinstance(raw, dict):
        raise ValueError("Federated evaluation must return an object")
    metrics: dict[str, float] = {}
    for name, value in raw.items():
        if not isinstance(name, str) or _METRIC_NAME.fullmatch(name) is None:
            continue
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            continue
        try:
            number = float(value)
        except OverflowError, ValueError:
            continue
        if math.isfinite(number):
            metrics[name] = number
    return metrics


class FederatedClientTask(FederatedRun):
    """Join a room as one federated client and train until it ends.

    The run directory, ``config.yaml`` and client contract come from the
    platform.  The server URL, room id and join secret come from the runner's
    client mode, which activates one :class:`ClientConnection` before
    ``Frame.run_prepared`` builds this task.
    """

    def run(self) -> None:
        self._require_task_type()
        connection = current_connection()
        if connection.client != self.contract.name:
            raise ValueError(
                f"Runner client {connection.client!r} does not match the client "
                f"contract {self.contract.name!r}"
            )
        context = self.context
        model = context.model
        model.to(context.accelerator.device)
        data = build_client_data(context, self.config, self.contract.split_file)
        write_client_scalers(Path(self.checkpoint_path), data)
        worker = LocalWorker(context, self.config, self.contract, data)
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


__all__ = ["FederatedClientFailure", "FederatedClientTask", "LocalWorker"]
