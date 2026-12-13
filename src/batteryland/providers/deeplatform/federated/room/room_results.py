"""Build and write the room run's result artefacts.

Everything here is derived from the operator's completed rounds and the private
client directories.  The controller still decides when each artefact is
published and in which order; these helpers only validate, aggregate and
atomically write the files.
"""

from __future__ import annotations

import json
import math
import os
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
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

_FINAL_METRIC_NAME = re.compile(r"(?:val|test)_[A-Za-z0-9_.-]+")
_JOIN_REQUEST_NAME = "federated-join.json"
CLIENT_SCALER_NAMES = ("label_scaler", "life_class_scaler")


@dataclass(frozen=True, slots=True)
class _ClientSummary:
    samples: int
    metrics: dict[str, float]
    final: dict[str, float] | None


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
        train, validation, test = _round_means(record)
        line = {
            "epoch": record.round,
            "train": train,
            "validation": validation,
            "test": test,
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
    if result.completed_rounds != plan.plan.rounds:
        raise RoomRunError("The federated room did not complete every configured round")
    if result.failure is not None:
        raise RoomRunError("A completed room result must not carry a failure")
    last_round = [record for record in result.round_results if record.round == plan.plan.rounds]
    if len(last_round) != 1:
        raise RoomRunError("The federated room result has no unique last round")
    return last_round[0]


def build_final_results(
    *,
    client_directories: Mapping[str, Path],
    client_names: Sequence[str],
    plan: RoomPlan,
    record: RoundResult,
    room_id: str,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Build the root result documents from the private client summaries.

    The room server stores each client's uploaded last-round metrics but only
    the combined sample count.  The client-written ``federated-client.json`` is
    the only local proof of that client's samples, local metrics and final
    evaluation, so require it to agree with the server before exposing anything
    to the UI.
    """
    rounds = plan.plan.rounds
    expected = list(client_names)
    server_clients = list(record.clients)
    if (
        len(server_clients) != len(expected)
        or len(set(server_clients)) != len(server_clients)
        or set(server_clients) != set(expected)
    ):
        raise RoomRunError(
            "The federated room last round does not name exactly the started clients"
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

    summaries: list[tuple[str, _ClientSummary]] = []
    total_samples = 0
    for name in expected:
        directory = client_directories.get(name)
        if directory is None:
            raise RoomRunError(f"Client {name!r} has no private run directory")
        summary = _read_client_summary(
            directory / CLIENT_SUMMARY_NAME,
            client=name,
            room_id=room_id,
            round_number=rounds,
        )
        if summary.metrics != server_metrics.get(name):
            raise RoomRunError(f"Client {name!r} local metrics do not match the room's last round")
        total_samples += summary.samples
        summaries.append((name, summary))
    if total_samples != record.samples:
        raise RoomRunError("The client sample counts do not match the room's last-round total")

    validation = _final_stage_means(summaries, "val_")
    test = _final_stage_means(summaries, "test_")
    best: dict[str, Any] = {
        "selection_rule": "last_round",
        "epoch": rounds,
        "validation_best_round": None,
        "validation": validation,
        "test": test,
        "test_predictions": [],
    }
    clients: list[dict[str, Any]] = []
    for name, summary in summaries:
        clients.append(
            {
                "name": name,
                "dataset": _client_dataset(client_directories[name]),
                "samples": summary.samples,
                "train": {"loss": _summary_loss(summary.metrics, name)},
                "evaluation": _evaluation(summary.final),
            }
        )
    detail: dict[str, Any] = {
        "selection_rule": "last_round",
        "best_round": None,
        "last_round": rounds,
        "rounds": {
            "best": None,
            "last": {
                "round": rounds,
                "clients": clients,
            },
        },
    }
    return best, detail


def copy_client_scalers(
    *,
    experiment_dir: Path,
    client_directories: Mapping[str, Path],
    client_names: Sequence[str],
) -> str | None:
    """Publish the first complete client scaler pair beside the last weights.

    Every client writes the same room-wide scalers under its own checkpoint
    directory.  The last global model's bundle expects both files in the same
    directory as ``model.safetensors``, so copy them from the first started
    client that has the complete pair.  A room whose clients wrote none keeps
    the old weight-only checkpoint.
    """
    for name in client_names:
        directory = client_directories.get(name)
        if directory is None:
            continue
        sources = [directory / "checkpoint" / scaler for scaler in CLIENT_SCALER_NAMES]
        if any(source.is_symlink() or not source.is_file() for source in sources):
            continue
        target_dir = experiment_dir / LAST_WEIGHTS.parent
        if target_dir.exists() and (target_dir.is_symlink() or not target_dir.is_dir()):
            raise RoomRunError("The last-checkpoint directory is unsafe")
        target_dir.mkdir(parents=True, exist_ok=True)
        if target_dir.is_symlink() or not target_dir.is_dir():
            raise RoomRunError("The last-checkpoint directory is unsafe")
        for source, scaler in zip(sources, CLIENT_SCALER_NAMES, strict=True):
            replace_bytes(target_dir / scaler, source.read_bytes(), mode=0o600, fsync=True)
        return name
    return None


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


def write_best_result(experiment_dir: Path, record: Mapping[str, Any]) -> None:
    """Write the last-round best result document."""
    replace_json(
        experiment_dir / BEST_RESULT_NAME,
        dict(record),
        indent=2,
        mode=0o600,
        fsync=True,
    )


def write_federated_clients(experiment_dir: Path, detail: Mapping[str, Any]) -> None:
    """Write the per-client detail the UI reads after a completed room."""
    replace_json(
        experiment_dir / FEDERATED_CLIENTS_NAME,
        dict(detail),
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


def _round_means(
    record: RoundResult,
) -> tuple[dict[str, float], dict[str, float], dict[str, float]]:
    """Aggregate one round's client metrics into the shared metrics row."""
    clients = record.client_metrics
    losses: list[float] = []
    for metrics in clients.values():
        value = metrics.get("loss")
        if isinstance(value, (int, float)) and not isinstance(value, bool) and _finite_value(value):
            losses.append(float(value))
    train: dict[str, float] = {}
    if clients and len(losses) == len(clients):
        train = {"loss": math.fsum(losses) / len(losses)}
    return train, _client_stage_means(clients, "val_"), _client_stage_means(clients, "test_")


def _client_stage_means(
    clients: Mapping[str, Mapping[str, float]], prefix: str
) -> dict[str, float]:
    grouped: dict[str, list[float]] = {}
    for metrics in clients.values():
        for name, value in metrics.items():
            if not name.startswith(prefix) or len(name) == len(prefix):
                continue
            if _finite_value(value):
                grouped.setdefault(name[len(prefix) :], []).append(float(value))
    return {name: math.fsum(values) / len(values) for name, values in grouped.items()}


def _final_stage_means(
    summaries: Sequence[tuple[str, _ClientSummary]], prefix: str
) -> dict[str, float]:
    grouped: dict[str, list[float]] = {}
    for _name, summary in summaries:
        if summary.final is None:
            continue
        for name, value in summary.final.items():
            if not name.startswith(prefix) or len(name) == len(prefix):
                continue
            grouped.setdefault(name[len(prefix) :], []).append(value)
    return {name: math.fsum(values) / len(values) for name, values in grouped.items()}


def _evaluation(final: Mapping[str, float] | None) -> dict[str, dict[str, float]]:
    if final is None:
        return {"validation": {}, "test": {}}
    return {
        "validation": _strip_stage(final, "val_"),
        "test": _strip_stage(final, "test_"),
    }


def _strip_stage(final: Mapping[str, float], prefix: str) -> dict[str, float]:
    return {
        name[len(prefix) :]: value
        for name, value in final.items()
        if name.startswith(prefix) and len(name) > len(prefix)
    }


def _summary_loss(metrics: Mapping[str, float], client: str) -> float:
    value = metrics.get("loss")
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not _finite_value(value):
        raise RoomRunError(
            f"Client {client!r} did not report a finite local loss for the last round"
        )
    return float(value)


def _read_client_summary(
    path: Path,
    *,
    client: str,
    room_id: str,
    round_number: int,
) -> _ClientSummary:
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
    if "final" not in raw:
        raise RoomRunError(f"Client {client!r} did not report its final evaluation")
    final = _client_final(raw["final"], client=client, round_number=round_number)
    return _ClientSummary(samples=samples, metrics=metrics, final=final)


def _client_dataset(directory: Path) -> dict[str, Any] | None:
    """Read the dataset the client named in its own join request, if still present."""
    path = directory / _JOIN_REQUEST_NAME
    if path.is_symlink() or not path.is_file():
        return None
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except OSError, ValueError:
        return None
    dataset = raw.get("dataset") if isinstance(raw, dict) else None
    return dataset if isinstance(dataset, dict) else None


def _client_final(value: Any, *, client: str, round_number: int) -> dict[str, float] | None:
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) != {"round", "metrics"}:
        raise RoomRunError(f"Client {client!r} did not report a valid final evaluation")
    number = value["round"]
    if isinstance(number, bool) or not isinstance(number, int) or number != round_number:
        raise RoomRunError(f"Client {client!r} did not report a valid final evaluation")
    metrics = _finite_metric_map(value["metrics"], client)
    for name in metrics:
        if _FINAL_METRIC_NAME.fullmatch(name) is None:
            raise RoomRunError(f"Client {client!r} did not report a valid final evaluation")
    return metrics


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
        if not _finite_value(measurement):
            raise RoomRunError(
                f"Client {client!r} did not report finite local metrics for the last round"
            )
        metrics[name] = float(measurement)
    return metrics


def _finite_value(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    try:
        return math.isfinite(float(value))
    except OverflowError, ValueError:
        return False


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
