"""Validate the prepared room inputs and lay out its private client copies.

This module produces the validated :class:`RoomPlan`, the private sibling
directory holding one copy of the run inputs per client, and the initial model
file those clients share.  It never creates a room, keeps a join secret or owns
a process; those remain the controller's responsibility.
"""

from __future__ import annotations

import os
import uuid
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import yaml

from batteryland.common.atomic import replace_bytes
from batteryland.providers.deeplatform.federated.config import (
    TASK_TYPE,
    FederatedConfig,
)
from batteryland.providers.deeplatform.federated.config import load as load_federated_config
from batteryland.providers.deeplatform.federated.room.room_contract import (
    RoomControllerError,
    RoomPlan,
    RoomPreparationError,
)
from batteryland.providers.deeplatform.federated.room.room_model import (
    ModelWriter,
    verify_model_file,
)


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
        federated = load_federated_config(federated_path)
    except ValueError as exc:
        raise RoomPreparationError(f"The experiment federated.json is invalid: {exc}") from None
    _validate_native_config(native, federated)

    mate = native.get("mate")
    raw_experiment = mate.get("experiment") if isinstance(mate, dict) else None
    experiment_id = (
        raw_experiment
        if isinstance(raw_experiment, str) and raw_experiment.strip()
        else directory.name
    )
    execution_id = environment.get("BATTERYLAND_EXECUTION_ID", "").strip() or "execution"
    room_name = f"{_label(experiment_id)}-{_label(execution_id)}-{uuid.uuid4().hex}"
    return RoomPlan(
        federated=federated,
        config=native,
        experiment_id=experiment_id.strip(),
        execution_id=execution_id,
        room_name=room_name,
    )


def _validate_native_config(config: Mapping[str, Any], federated: FederatedConfig) -> None:
    task = config.get("task")
    declared = task.get("type") if isinstance(task, dict) else None
    if not isinstance(declared, str) or declared.casefold() != TASK_TYPE.casefold():
        raise RoomPreparationError(f"Room mode requires task.type = {TASK_TYPE!r}")
    params = task.get("params") if isinstance(task, dict) else None
    if not isinstance(params, dict):
        raise RoomPreparationError("Room mode requires task.params")
    strategy = params.get("strategy")
    if not isinstance(strategy, dict):
        raise RoomPreparationError("Room mode requires task.params.strategy")
    name = strategy.get("name")
    parameters = strategy.get("parameters", {})
    if not isinstance(name, str) or not name.strip() or not isinstance(parameters, dict):
        raise RoomPreparationError("task.params.strategy requires a name and parameter object")
    if name.casefold() != federated.strategy.name:
        raise RoomPreparationError("task.params.strategy.name differs from federated.json")
    if parameters != federated.strategy.parameters:
        raise RoomPreparationError("task.params.strategy.parameters differs from federated.json")
    rounds = params.get("rounds")
    if isinstance(rounds, bool) or not isinstance(rounds, int) or rounds <= 0:
        raise RoomPreparationError("task.params.rounds must be a positive integer")
    if rounds != federated.rounds:
        raise RoomPreparationError("task.params.rounds differs from federated.json")
    local_epochs = params.get("local_epochs")
    if isinstance(local_epochs, bool) or not isinstance(local_epochs, int) or local_epochs <= 0:
        raise RoomPreparationError("task.params.local_epochs must be a positive integer")
    if local_epochs != federated.local_epochs:
        raise RoomPreparationError("task.params.local_epochs differs from federated.json")
    names = [client.name for client in federated.clients]
    for name in names:
        if (
            not name.strip()
            or name != name.strip()
            or "\x00" in name
            or "/" in name
            or "\\" in name
            or name in {".", ".."}
            or not name.isprintable()
        ):
            raise RoomPreparationError(
                "federated.json contains a client name that is not a plain label"
            )
    declared_names = params.get("clients")
    if declared_names is not None and declared_names != names:
        raise RoomPreparationError("task.params.clients differs from federated.json")


def create_client_directories(experiment_dir: Path, plan: RoomPlan) -> Path:
    """Create the private sibling directory with one 0700 copy per client."""
    config_bytes = (experiment_dir / "config.yaml").read_bytes()
    federated_bytes = (experiment_dir / "federated.json").read_bytes()
    root = experiment_dir.parent / (f".{experiment_dir.name}-clients-{uuid.uuid4().hex}")
    try:
        root.mkdir(mode=0o700)
    except FileExistsError:
        raise RoomPreparationError("A private client directory could not be allocated") from None
    except OSError:
        raise RoomPreparationError("A private client directory could not be created") from None
    try:
        os.chmod(root, 0o700)
        if root.is_symlink() or not root.is_dir():
            raise RoomPreparationError("The private client directory is unsafe")
        for index, _client in enumerate(plan.federated.clients, start=1):
            directory = root / f"client-{index:04d}"
            directory.mkdir(mode=0o700)
            os.chmod(directory, 0o700)
            if directory.is_symlink() or not directory.is_dir():
                raise RoomPreparationError("A private client directory is unsafe")
            replace_bytes(directory / "config.yaml", config_bytes, mode=0o600, fsync=True)
            replace_bytes(
                directory / "federated.json",
                federated_bytes,
                mode=0o600,
                fsync=True,
            )
    except RoomControllerError:
        raise
    except OSError as exc:
        raise RoomPreparationError("The private client directories could not be prepared") from exc
    return root


def write_initial_model(
    *,
    client_root: Path | None,
    plan: RoomPlan,
    bridge_writer: ModelWriter,
) -> Path:
    """Write the shared initial model and verify the bridge's response."""
    if client_root is None:
        raise RoomPreparationError("The private client directory is unavailable")
    target = client_root / "initial-model.safetensors"
    source = plan.federated.initial_weights
    try:
        response = bridge_writer(config=plan.config, target=target, source=source)
    except RoomControllerError:
        raise
    except Exception:
        raise RoomPreparationError("The initial federated model could not be written") from None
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
    return target


def _label(value: str) -> str:
    cleaned = "".join(
        character if character.isalnum() or character in {"-", "_", "."} else "-"
        for character in value.strip()
    )
    return cleaned[:64] or "room"
