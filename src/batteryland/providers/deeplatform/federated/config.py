"""Read and validate the ``federated.json`` written into a run directory.

The next lane's ``prepare`` owns producing this file; the engine owns rejecting
a malformed one before any training starts.  The schema is deliberately small
and explicit: the platform resolves a federated split into per-client split
files plus shared validation and test documents, so the runner never needs the
database record or the split payload.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

from batteryland.provider.federated import Record

VERSION = 1
TASK_TYPE = "BatteryLifeFederated"

_ALLOWED_FIELDS = {
    "version",
    "strategy",
    "rounds",
    "local_epochs",
    "clients",
    "val",
    "test",
    "initial_weights",
    "selection",
}
_ALLOWED_STRATEGY_FIELDS = {"name", "parameters"}
_ALLOWED_SELECTION_FIELDS = {"stage", "metric", "direction"}


@dataclass(frozen=True, slots=True)
class ClientSpec:
    """One client's name and the split document with its training members."""

    name: str
    split_file: Path


@dataclass(frozen=True, slots=True)
class StrategySpec:
    """The algorithm name and its JSON parameter mapping."""

    name: str
    parameters: Record


@dataclass(frozen=True, slots=True)
class SelectionRule:
    """The round the final result selects as best."""

    stage: str
    metric: str
    direction: str

    def as_record(self) -> Record:
        return {"stage": self.stage, "metric": self.metric, "direction": self.direction}


@dataclass(frozen=True, slots=True)
class FederatedConfig:
    """The validated engine contract for one federated run."""

    version: int
    strategy: StrategySpec
    rounds: int
    local_epochs: int
    clients: tuple[ClientSpec, ...]
    val: Path
    test: Path
    initial_weights: Path | None
    selection: SelectionRule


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


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    value: dict[str, object] = {}
    for key, item in pairs:
        if key in value:
            raise ValueError(f"Duplicate key in federated configuration: {key!r}")
        value[key] = item
    return value


def load(path: Path) -> FederatedConfig:
    """Parse and validate ``federated.json`` at ``path``.

    Raises:
        ValueError: The file is missing, malformed, or references a missing
            split/weights file.
    """
    target = Path(path)
    try:
        raw = json.loads(target.read_text(encoding="utf-8"), object_pairs_hook=_unique_object)
    except OSError as exc:
        raise ValueError(f"Federated configuration cannot be read: {target}") from exc
    except json.JSONDecodeError as exc:
        raise ValueError(f"Federated configuration is not valid JSON: {target}: {exc}") from exc
    document = _object(raw, "federated.json")
    unknown = set(document) - _ALLOWED_FIELDS
    if unknown:
        raise ValueError(f"federated.json has unknown fields: {', '.join(sorted(unknown))}")
    required = _ALLOWED_FIELDS - {"initial_weights"}
    missing = required - set(document)
    if missing:
        raise ValueError(f"federated.json is missing fields: {', '.join(sorted(missing))}")

    version = document["version"]
    if isinstance(version, bool) or version != VERSION:
        raise ValueError(f"federated.json version must be {VERSION}")

    strategy_raw = _object(document["strategy"], "strategy")
    unknown = set(strategy_raw) - _ALLOWED_STRATEGY_FIELDS
    if unknown:
        raise ValueError(f"strategy has unknown fields: {', '.join(sorted(unknown))}")
    if "name" not in strategy_raw:
        raise ValueError("strategy.name is required")
    strategy = StrategySpec(
        name=_string(strategy_raw["name"], "strategy.name").casefold(),
        parameters=_object(strategy_raw.get("parameters", {}), "strategy.parameters"),
    )

    rounds = _positive_int(document["rounds"], "rounds")
    local_epochs = _positive_int(document["local_epochs"], "local_epochs")

    raw_clients = document["clients"]
    if not isinstance(raw_clients, list) or len(raw_clients) < 2:
        raise ValueError("clients must contain at least two client objects")
    clients: list[ClientSpec] = []
    names: set[str] = set()
    for index, item in enumerate(raw_clients):
        client = _object(item, f"clients[{index}]")
        unknown = set(client) - {"name", "split_file"}
        if unknown:
            raise ValueError(f"clients[{index}] has unknown fields: {', '.join(sorted(unknown))}")
        name = _string(client.get("name"), f"clients[{index}].name")
        if name in names:
            raise ValueError(f"clients[{index}].name is duplicated: {name!r}")
        names.add(name)
        clients.append(
            ClientSpec(
                name=name,
                split_file=_path(client.get("split_file"), f"clients[{index}].split_file"),
            )
        )

    selection_raw = _object(document["selection"], "selection")
    unknown = set(selection_raw) - _ALLOWED_SELECTION_FIELDS
    if unknown:
        raise ValueError(f"selection has unknown fields: {', '.join(sorted(unknown))}")
    selection = SelectionRule(
        stage=_string(selection_raw.get("stage"), "selection.stage"),
        metric=_string(selection_raw.get("metric"), "selection.metric"),
        direction=_string(selection_raw.get("direction"), "selection.direction"),
    )
    expected = SelectionRule(stage="validation", metric="mape", direction="lowest")
    if selection != expected:
        raise ValueError(
            "selection must be validation MAPE with direction 'lowest' "
            f"(got {selection.as_record()!r})"
        )

    initial = document.get("initial_weights")
    initial_weights = None if initial is None else _path(initial, "initial_weights")

    return FederatedConfig(
        version=VERSION,
        strategy=strategy,
        rounds=rounds,
        local_epochs=local_epochs,
        clients=tuple(clients),
        val=_path(document["val"], "val"),
        test=_path(document["test"], "test"),
        initial_weights=initial_weights,
        selection=selection,
    )
