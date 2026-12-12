"""Build and write the room run's result artefacts.

Everything here is derived from the operator's result and the private client
directories.  The controller still decides when each artefact is published and
in which order; these helpers only validate, generate and atomically write the
files.
"""

from __future__ import annotations

import json
import math
import os
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from batteryland.common.atomic import replace_bytes, replace_json
from batteryland.providers.deeplatform.federated.room.operator import RoomResult, RoundResult
from batteryland.providers.deeplatform.federated.room.room_contract import (
    BEST_RESULT_NAME,
    CLIENT_SUMMARY_NAME,
    FEDERATED_CLIENTS_NAME,
    LAST_WEIGHTS,
    METRICS_NAME,
    ROOM_RESULT_NAME,
    RoomPlan,
    RoomRunError,
)


def emit_rounds(
    *,
    experiment_dir: Path,
    rounds: int,
    result: RoomResult,
    next_round: int,
    final: bool,
) -> int:
    """Append metrics for newly completed rounds and return the next round number."""
    if result.rounds != rounds:
        raise RoomRunError("The federated room result round count differs from the prepared run")
    by_round: dict[int, RoundResult] = {}
    for record in result.round_results:
        number = record.round
        if number < 1 or number > rounds:
            raise RoomRunError("The federated room result contains a round outside the run")
        if number in by_round:
            raise RoomRunError("The federated room result contains a duplicate round")
        by_round[number] = record
    while next_round in by_round:
        record = by_round[next_round]
        # The room server does not expose local training loss.  Keep the
        # stage object but never invent a value for it.
        line = {
            "epoch": record.round,
            "train": {},
            "validation": dict(record.validation),
            "test": dict(record.test),
        }
        _append_jsonl(experiment_dir / METRICS_NAME, line)
        next_round += 1
    if final and result.completed_rounds != rounds:
        raise RoomRunError("The federated room did not complete every configured round")
    if final and next_round != rounds + 1:
        raise RoomRunError("The federated room result did not include every completed round")
    return next_round


def last_round_record(plan: RoomPlan, result: RoomResult) -> RoundResult:
    """Validate a completed result and return its unique last round."""
    if result.status != "completed":
        raise RoomRunError("Only a completed room can produce the final result")
    if result.completed_rounds != plan.federated.rounds:
        raise RoomRunError("The federated room did not complete every configured round")
    if result.failure is not None:
        raise RoomRunError("A completed room result must not carry a failure")
    last_round = [
        record for record in result.round_results if record.round == plan.federated.rounds
    ]
    if len(last_round) != 1:
        raise RoomRunError("The federated room result has no unique last round")
    return last_round[0]


def client_round_detail(
    *,
    client_root: Path | None,
    plan: RoomPlan,
    record: RoundResult,
    room_id: str,
) -> dict[str, Any]:
    """Build the root per-client last-round detail from private summaries.

    The room server stores each client's uploaded metrics for the last
    round but only the combined sample count.  The client-written
    ``federated-client.json`` is the only local proof of that client's
    samples and local metrics, so require it to agree with the server
    before exposing anything to the UI.
    """
    if client_root is None:
        raise RoomRunError("The private client directory is unavailable")
    expected = [client.name for client in plan.federated.clients]
    server_clients = list(record.clients)
    if (
        len(server_clients) != len(expected)
        or len(set(server_clients)) != len(server_clients)
        or set(server_clients) != set(expected)
    ):
        raise RoomRunError(
            "The federated room last round does not name exactly the prepared clients"
        )
    server_metrics = record.client_metrics
    if set(server_metrics) != set(expected):
        raise RoomRunError("The federated room last round is missing a client's local metrics")
    if (
        isinstance(record.samples, bool)
        or not isinstance(record.samples, int)
        or record.samples <= 0
    ):
        raise RoomRunError("The federated room last round has an invalid sample count")

    clients: list[dict[str, Any]] = []
    total_samples = 0
    for index, client in enumerate(plan.federated.clients, start=1):
        directory = client_root / f"client-{index:04d}"
        summary = _read_client_summary(
            directory / CLIENT_SUMMARY_NAME,
            client=client.name,
            room_id=room_id,
            round_number=plan.federated.rounds,
        )
        samples, metrics = summary
        expected_metrics = server_metrics.get(client.name)
        if metrics != expected_metrics:
            raise RoomRunError(
                f"Client {client.name!r} local metrics do not match the room's last round"
            )
        total_samples += samples
        clients.append(
            {
                "name": client.name,
                "samples": samples,
                "train": dict(metrics),
                "evaluation": {},
            }
        )
    if total_samples != record.samples:
        raise RoomRunError("The client sample counts do not match the room's last-round total")
    return {
        "selection_rule": "last_round",
        "best_round": None,
        "last_round": plan.federated.rounds,
        "rounds": {
            "best": None,
            "last": {
                "round": plan.federated.rounds,
                "clients": clients,
            },
        },
    }


def write_last_weights(experiment_dir: Path, content: bytes) -> None:
    """Atomically publish the validated final model under its fixed path."""
    target = experiment_dir / LAST_WEIGHTS
    parent = target.parent
    if parent.exists() and (parent.is_symlink() or not parent.is_dir()):
        raise RoomRunError("The last-checkpoint directory is unsafe")
    parent.mkdir(parents=True, exist_ok=True)
    if parent.is_symlink() or not parent.is_dir():
        raise RoomRunError("The last-checkpoint directory is unsafe")
    replace_bytes(target, content, mode=0o600, fsync=True)


def write_best_result(experiment_dir: Path, plan: RoomPlan, record: RoundResult) -> None:
    """Write the last-round best result document."""
    best = {
        "selection_rule": "last_round",
        "epoch": plan.federated.rounds,
        "validation_best_round": None,
        "validation": dict(record.validation),
        "test": dict(record.test),
        "test_predictions": [],
    }
    replace_json(
        experiment_dir / BEST_RESULT_NAME,
        best,
        indent=2,
        mode=0o600,
        fsync=True,
    )


def write_federated_clients(experiment_dir: Path, detail: Mapping[str, Any]) -> None:
    """Write the per-client detail the UI reads after a completed room."""
    replace_json(
        experiment_dir / FEDERATED_CLIENTS_NAME,
        detail,
        indent=2,
        mode=0o600,
        fsync=True,
    )


def sync_metrics(experiment_dir: Path) -> None:
    """Flush the already appended metrics file when it exists."""
    _fsync_if_present(experiment_dir / METRICS_NAME)


def archive_room_result(experiment_dir: Path, result: RoomResult) -> None:
    """Persist the operator's complete room result as failed-run evidence."""
    try:
        replace_json(
            experiment_dir / ROOM_RESULT_NAME,
            result.model_dump(mode="json"),
            indent=2,
            mode=0o600,
            fsync=True,
        )
    except OSError, ValueError:
        # The room result is evidence, not the platform result.  A failure
        # to write it must not turn a completed room into a success by
        # pretending the artefact exists.
        raise RoomRunError("The federated room result could not be archived") from None


def _read_client_summary(
    path: Path,
    *,
    client: str,
    room_id: str,
    round_number: int,
) -> tuple[int, dict[str, float]]:
    """Read one client's completed summary and return its last-round detail."""
    if path.is_symlink() or not path.is_file():
        raise RoomRunError(f"Client {client!r} did not write a completed federated-client.json")
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except OSError, ValueError:
        raise RoomRunError(
            f"Client {client!r} did not write a completed federated-client.json"
        ) from None
    if (
        not isinstance(raw, dict)
        or raw.get("client") != client
        or raw.get("room") != room_id
        or raw.get("status") != "completed"
    ):
        raise RoomRunError(f"Client {client!r} did not write a completed federated-client.json")
    rounds = raw.get("rounds")
    if not isinstance(rounds, list):
        raise RoomRunError(f"Client {client!r} did not report a valid round history")
    matches: list[dict[str, Any]] = []
    for item in rounds:
        if not isinstance(item, dict):
            raise RoomRunError(f"Client {client!r} did not report a valid round history")
        number = item.get("round")
        if (
            isinstance(number, bool)
            or not isinstance(number, int)
            or number < 1
            or number > round_number
        ):
            raise RoomRunError(f"Client {client!r} did not report a valid round history")
        if number == round_number:
            matches.append(item)
    if len(matches) != 1:
        raise RoomRunError(f"Client {client!r} did not report exactly the last room round")
    samples = matches[0].get("samples")
    if isinstance(samples, bool) or not isinstance(samples, int) or samples <= 0:
        raise RoomRunError(
            f"Client {client!r} did not report a positive sample count for the last round"
        )
    metrics = _finite_metric_map(matches[0].get("metrics"), client)
    return samples, metrics


def _finite_metric_map(value: Any, client: str) -> dict[str, float]:
    if not isinstance(value, dict):
        raise RoomRunError(
            f"Client {client!r} did not report finite local metrics for the last round"
        )
    metrics: dict[str, float] = {}
    for name, measurement in value.items():
        if not isinstance(name, str) or not name:
            raise RoomRunError(
                f"Client {client!r} did not report finite local metrics for the last round"
            )
        if isinstance(measurement, bool) or not isinstance(measurement, (int, float)):
            raise RoomRunError(
                f"Client {client!r} did not report finite local metrics for the last round"
            )
        try:
            number = float(measurement)
        except OverflowError, ValueError:
            raise RoomRunError(
                f"Client {client!r} did not report finite local metrics for the last round"
            ) from None
        if not math.isfinite(number):
            raise RoomRunError(
                f"Client {client!r} did not report finite local metrics for the last round"
            )
        metrics[name] = number
    return metrics


def _append_jsonl(target: Path, record: Mapping[str, Any]) -> None:
    payload = (json.dumps(record, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8")
    flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND
    flags |= getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(target, flags, 0o600)
    try:
        remaining = memoryview(payload)
        while remaining:
            written = os.write(descriptor, remaining)
            if written <= 0:
                raise OSError("short write")
            remaining = remaining[written:]
    finally:
        os.close(descriptor)


def _fsync_if_present(path: Path) -> None:
    if path.is_symlink() or not path.is_file():
        return
    with path.open("rb") as stream:
        os.fsync(stream.fileno())
