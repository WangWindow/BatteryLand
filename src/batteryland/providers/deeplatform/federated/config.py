"""Read the two federated JSON documents, each with one strict schema.

The room directory carries the room plan (``federated.json``) that only the
controller reads.  Each client directory carries a client contract
(``federated.json``) that only that client task reads.  The two documents share
the version number but nothing else: the controller knows the strategy, rounds,
local epochs and expected client count, while a client knows only its own name
and the private split file it trains on.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

from batteryland.providers.federated import Record

VERSION = 1
TASK_TYPE = "BatteryLifeFederated"

_ROOM_FIELDS = {
    "version",
    "name",
    "strategy",
    "rounds",
    "local_epochs",
    "expected_clients",
    "initial_weights",
}
_ROOM_REQUIRED_FIELDS = _ROOM_FIELDS - {"name"}
_STRATEGY_FIELDS = {"name", "parameters"}
_CONTRACT_FIELDS = {"version", "client"}
_CLIENT_FIELDS = {"name", "split_file"}


@dataclass(frozen=True, slots=True)
class StrategySpec:
    """The algorithm name and its JSON parameter mapping."""

    name: str
    parameters: Record


@dataclass(frozen=True, slots=True)
class RoomPlanConfig:
    """The validated room plan the controller owns."""

    version: int
    name: str | None
    strategy: StrategySpec
    rounds: int
    local_epochs: int
    expected_clients: int
    initial_weights: Path | None


@dataclass(frozen=True, slots=True)
class ClientContract:
    """The validated contract one client process runs from."""

    version: int
    name: str
    split_file: Path


def _object(value: object, label: str) -> dict[str, object]:
    if not isinstance(value, dict):
        raise ValueError(f"{label} must be an object")
    return value


def _string(value: object, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{label} must be a non-empty string")
    return value


def _positive_int(value: object, label: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{label} must be a positive integer")
    return value


def _path(value: object, label: str) -> Path:
    text = _string(value, label)
    path = Path(text).expanduser()
    if not path.is_absolute():
        raise ValueError(f"{label} must be an absolute path")
    if not path.is_file():
        raise ValueError(f"{label} does not exist or is not a file: {path}")
    if path.is_symlink():
        raise ValueError(f"{label} must not be a symbolic link: {path}")
    return path


def plain_label(value: object, label: str) -> str:
    """Return a value usable as one directory name below a shared root."""
    text = _string(value, label)
    if (
        text != text.strip()
        or "\x00" in text
        or "/" in text
        or "\\" in text
        or text in {".", ".."}
        or not text.isprintable()
    ):
        raise ValueError(f"{label} must be a plain label")
    return text


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    value: dict[str, object] = {}
    for key, item in pairs:
        if key in value:
            raise ValueError(f"Duplicate key in federated configuration: {key!r}")
        value[key] = item
    return value


def _read_json(path: Path, label: str) -> dict[str, object]:
    target = Path(path)
    try:
        raw = json.loads(target.read_text(encoding="utf-8"), object_pairs_hook=_unique_object)
    except OSError as exc:
        raise ValueError(f"{label} cannot be read: {target}") from exc
    except json.JSONDecodeError as exc:
        raise ValueError(f"{label} is not valid JSON: {target}: {exc}") from exc
    return _object(raw, label)


def _strict_fields(document: dict[str, object], allowed: set[str], label: str) -> None:
    unknown = set(document) - allowed
    if unknown:
        raise ValueError(f"{label} has unknown fields: {', '.join(sorted(unknown))}")
    missing = allowed - set(document)
    if missing:
        raise ValueError(f"{label} is missing fields: {', '.join(sorted(missing))}")


def _version(document: dict[str, object], label: str) -> int:
    version = document["version"]
    if isinstance(version, bool) or version != VERSION:
        raise ValueError(f"{label} version must be {VERSION}")
    return VERSION


def load_room_plan(path: Path) -> RoomPlanConfig:
    """Parse and validate the room's ``federated.json`` plan.

    Raises:
        ValueError: The file is missing, malformed, names unknown fields, or
            references a missing initial-weights file.
    """
    document = _read_json(path, "federated.json")
    unknown = set(document) - _ROOM_FIELDS
    missing = _ROOM_REQUIRED_FIELDS - set(document)
    if unknown:
        raise ValueError(f"federated.json has unknown fields: {', '.join(sorted(unknown))}")
    if missing:
        raise ValueError(f"federated.json is missing fields: {', '.join(sorted(missing))}")
    version = _version(document, "federated.json")
    raw_name = document.get("name")
    name = None if raw_name is None else _string(raw_name, "name")

    strategy_raw = _object(document["strategy"], "strategy")
    _strict_fields(strategy_raw, _STRATEGY_FIELDS, "strategy")
    strategy = StrategySpec(
        name=_string(strategy_raw["name"], "strategy.name"),
        parameters=_object(strategy_raw["parameters"], "strategy.parameters"),
    )
    rounds = _positive_int(document["rounds"], "rounds")
    local_epochs = _positive_int(document["local_epochs"], "local_epochs")
    expected_clients = document["expected_clients"]
    if isinstance(expected_clients, bool) or not isinstance(expected_clients, int):
        raise ValueError("expected_clients must be an integer")
    if expected_clients < 2:
        raise ValueError("expected_clients must be at least 2")
    initial = document["initial_weights"]
    initial_weights = None if initial is None else _path(initial, "initial_weights")
    return RoomPlanConfig(
        version=version,
        name=name,
        strategy=strategy,
        rounds=rounds,
        local_epochs=local_epochs,
        expected_clients=expected_clients,
        initial_weights=initial_weights,
    )


def load_client_contract(path: Path) -> ClientContract:
    """Parse and validate one client's ``federated.json`` contract.

    Raises:
        ValueError: The file is missing, malformed, names unknown fields, or
            references a missing private split file.
    """
    document = _read_json(path, "federated.json")
    _strict_fields(document, _CONTRACT_FIELDS, "federated.json")
    version = _version(document, "federated.json")
    client = _object(document["client"], "client")
    _strict_fields(client, _CLIENT_FIELDS, "client")
    return ClientContract(
        version=version,
        name=plain_label(client["name"], "client.name"),
        split_file=_path(client["split_file"], "client.split_file"),
    )


__all__ = [
    "TASK_TYPE",
    "VERSION",
    "ClientContract",
    "RoomPlanConfig",
    "StrategySpec",
    "load_client_contract",
    "load_room_plan",
    "plain_label",
]
