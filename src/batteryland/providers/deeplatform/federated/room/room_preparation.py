"""Validate the prepared room inputs and discover the clients that join it.

This module produces the validated :class:`RoomPlan` and the request records of
the client directories the platform prepared below the room's sibling
``federated-clients`` root.  It never creates a room, keeps a join secret or owns
a process; those remain the controller's responsibility.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import yaml

from batteryland.providers.deeplatform.federated.config import (
    TASK_TYPE,
    load_client_contract,
    load_room_plan,
    plain_label,
)
from batteryland.providers.deeplatform.federated.room.room_contract import (
    JoinRequest,
    RoomControllerError,
    RoomPlan,
    RoomPreparationError,
)
from batteryland.providers.deeplatform.federated.room.room_model import (
    ModelWriter,
    verify_model_file,
)

_JOIN_FIELDS = {"name", "room", "dataset", "environment"}
_CLIENT_ROOT_NAME = "federated-clients"


def prepare_plan(
    *,
    experiment_dir: Path,
    provider_root: Path,
    runtime_root: Path,
    environment: Mapping[str, str],
) -> RoomPlan:
    """Validate the prepared inputs and derive one unique room name."""
    directory = experiment_dir
    if not directory.is_absolute():
        raise RoomPreparationError("The experiment directory must be absolute")
    if directory.is_symlink() or not directory.is_dir():
        raise RoomPreparationError("The experiment directory is unavailable")
    if provider_root.is_symlink() or not provider_root.is_dir():
        raise RoomPreparationError("The provider root is unavailable")
    if runtime_root.is_symlink() or not runtime_root.is_dir():
        raise RoomPreparationError("The runtime root is unavailable")
    config_path = directory / "config.yaml"
    federated_path = directory / "federated.json"
    for path, label in (
        (config_path, "config.yaml"),
        (federated_path, "federated.json"),
    ):
        if path.is_symlink() or not path.is_file():
            raise RoomPreparationError(f"The experiment {label} is unavailable")
    try:
        native = yaml.safe_load(config_path.read_text(encoding="utf-8"))
    except OSError, yaml.YAMLError:
        raise RoomPreparationError("The experiment config.yaml cannot be read") from None
    if not isinstance(native, dict):
        raise RoomPreparationError("The experiment config.yaml must be an object")
    try:
        plan = load_room_plan(federated_path)
    except ValueError as exc:
        raise RoomPreparationError(f"The experiment federated.json is invalid: {exc}") from None
    _validate_native_config(native)

    mate = native.get("mate")
    raw_experiment = mate.get("experiment") if isinstance(mate, dict) else None
    experiment_id = (
        raw_experiment
        if isinstance(raw_experiment, str) and raw_experiment.strip()
        else directory.name
    )
    execution_id = environment.get("BATTERYLAND_EXECUTION_ID", "").strip() or "execution"
    if plan.name is not None:
        room_name = f"{_label(plan.name)}-{uuid.uuid4().hex[:8]}"
    else:
        room_name = f"{_label(experiment_id)}-{_label(execution_id)}-{uuid.uuid4().hex}"
    return RoomPlan(
        plan=plan,
        config=native,
        experiment_id=experiment_id.strip(),
        execution_id=execution_id,
        room_name=room_name,
    )


def _validate_native_config(config: Mapping[str, Any]) -> None:
    task = config.get("task")
    declared = task.get("type") if isinstance(task, dict) else None
    if not isinstance(declared, str) or declared.casefold() != TASK_TYPE.casefold():
        raise RoomPreparationError(f"Room mode requires task.type = {TASK_TYPE!r}")
    params = task.get("params") if isinstance(task, dict) else None
    if params is not None:
        if not isinstance(params, dict):
            raise RoomPreparationError("Room mode requires task.params to be an object")
        if params:
            raise RoomPreparationError(
                "Room mode requires task.params to be empty; the strategy, rounds and "
                "local_epochs come from the server in the join response"
            )


def discover_join_requests(experiment_dir: Path) -> tuple[JoinRequest, ...]:
    """Return every valid join request for this room, sorted by client name.

    The platform creates one client directory per client and writes its join
    request last.  Requests for another room are ignored; a malformed request is
    an error that names its directory.
    """
    room = Path(experiment_dir).expanduser()
    if not room.is_absolute():
        raise RoomPreparationError("The experiment directory must be absolute")
    resolved_room = room.resolve()
    root = resolved_room.parent / _CLIENT_ROOT_NAME
    if not root.exists():
        return ()
    if root.is_symlink() or not root.is_dir():
        raise RoomPreparationError("The federated client root is unsafe")
    requests: list[JoinRequest] = []
    for directory in sorted(root.iterdir(), key=lambda item: item.name):
        if directory.is_symlink() or not directory.is_dir():
            raise RoomPreparationError(f"Federated client entry is unsafe: {directory}")
        request_path = directory / "federated-join.json"
        if not request_path.exists():
            continue
        if request_path.is_symlink() or not request_path.is_file():
            raise RoomPreparationError(f"Federated join request is unsafe: {directory}")
        request = _read_join_request(directory, request_path, resolved_room)
        if request is None:
            continue
        requests.append(request)
    requests.sort(key=lambda item: item.name)
    for previous, current in zip(requests, requests[1:], strict=False):
        if previous.name == current.name:
            raise RoomPreparationError(
                f"Duplicate federated join request for client {current.name!r}: "
                f"{previous.directory} and {current.directory}"
            )
    return tuple(requests)


def _read_join_request(directory: Path, path: Path, resolved_room: Path) -> JoinRequest | None:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise RoomPreparationError(
            f"Federated join request in {directory} is invalid: {exc}"
        ) from None
    if not isinstance(raw, dict):
        raise RoomPreparationError(f"Federated join request in {directory} must be an object")
    unknown = set(raw) - _JOIN_FIELDS
    missing = _JOIN_FIELDS - set(raw)
    if unknown or missing:
        raise RoomPreparationError(f"Federated join request in {directory} has invalid fields")
    room_text = raw["room"]
    if not isinstance(room_text, str) or not room_text.strip():
        raise RoomPreparationError(f"Federated join request in {directory} must name its room")
    try:
        requested_room = Path(room_text).expanduser()
        if not requested_room.is_absolute():
            raise ValueError("room must be an absolute path")
        if requested_room.resolve() != resolved_room:
            return None
    except (OSError, ValueError) as exc:
        raise RoomPreparationError(
            f"Federated join request in {directory} is invalid: {exc}"
        ) from None
    try:
        name = plain_label(raw["name"], "name")
    except ValueError as exc:
        raise RoomPreparationError(
            f"Federated join request in {directory} is invalid: {exc}"
        ) from None
    contract_path = directory / "federated.json"
    try:
        contract = load_client_contract(contract_path)
    except ValueError as exc:
        raise RoomPreparationError(
            f"Federated join request in {directory} is invalid: {exc}"
        ) from None
    if contract.name != name:
        raise RoomPreparationError(
            f"The client contract in {directory} names {contract.name!r}, not {name!r}"
        )
    config_path = directory / "config.yaml"
    if config_path.is_symlink() or not config_path.is_file():
        raise RoomPreparationError(f"The federated client in {directory} has no config.yaml")
    dataset = raw["dataset"]
    if not isinstance(dataset, dict):
        raise RoomPreparationError(f"Federated join request in {directory} has an invalid dataset")
    environment = raw["environment"]
    if not isinstance(environment, dict):
        raise RoomPreparationError(
            f"Federated join request in {directory} has an invalid environment"
        )
    extra: dict[str, str] = {}
    for key, value in environment.items():
        if not isinstance(key, str) or not key:
            raise RoomPreparationError(
                f"Federated join request in {directory} has an invalid environment"
            )
        if not isinstance(value, str):
            raise RoomPreparationError(
                f"Federated join request in {directory} has an invalid environment"
            )
        extra[key] = value
    return JoinRequest(name=name, directory=directory, environment=extra)


def write_initial_model(
    *,
    experiment_dir: Path,
    plan: RoomPlan,
    bridge_writer: ModelWriter,
) -> Path:
    """Write the room's initial model to a temporary file and verify it."""
    target = experiment_dir / f".initial-model-{uuid.uuid4().hex}.safetensors"
    try:
        response = bridge_writer(
            config=plan.config, target=target, source=plan.plan.initial_weights
        )
        checksum = response.get("sha256") if isinstance(response, Mapping) else None
        size = response.get("size") if isinstance(response, Mapping) else None
        if (
            not isinstance(checksum, str)
            or len(checksum) != 64
            or isinstance(size, bool)
            or not isinstance(size, int)
            or size < 0
        ):
            raise RoomPreparationError("The initial federated model response is incomplete")
        verify_model_file(target, checksum, size)
    except RoomPreparationError:
        target.unlink(missing_ok=True)
        raise
    except RoomControllerError:
        target.unlink(missing_ok=True)
        raise
    except Exception:
        target.unlink(missing_ok=True)
        raise RoomPreparationError("The initial federated model could not be written") from None
    return target


def _label(value: str) -> str:
    cleaned = "".join(
        character if character.isalnum() or character in {"-", "_", "."} else "-"
        for character in value.strip()
    )
    return cleaned[:64] or "room"


__all__ = ["discover_join_requests", "prepare_plan", "write_initial_model"]
