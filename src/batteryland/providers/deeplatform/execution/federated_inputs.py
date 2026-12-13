"""Write the room plan the federated engine reads from one prepared directory.

The platform creates the room on its managed server; the clients join it
later and choose their own datasets.  The prepared directory therefore holds no
data documents at all: only ``config.yaml`` and this plan.
"""

import json
from pathlib import Path

from batteryland.common.atomic import publish_file
from batteryland.common.errors import DomainError
from batteryland.common.types import Record

PLAN_NAME = "federated.json"
PLAN_VERSION = 1


def federated_settings(value: object) -> Record:
    """Validate the room settings execution put in the prepared resources."""
    if not isinstance(value, dict):
        raise DomainError(
            "integration_precondition_failed", "Federated room settings were not materialized"
        )
    strategy = value.get("strategy")
    expected_clients = value.get("expected_clients")
    rounds = value.get("rounds")
    local_epochs = value.get("local_epochs")
    if (
        not isinstance(strategy, dict)
        or not isinstance(strategy.get("name"), str)
        or not strategy["name"].strip()
        or not isinstance(strategy.get("parameters", {}), dict)
    ):
        raise DomainError(
            "integration_precondition_failed", "Federated strategy settings are invalid"
        )
    if type(expected_clients) is not int or expected_clients < 2:
        raise DomainError(
            "integration_precondition_failed",
            "Federated expected_clients must be an integer of at least 2",
        )
    if type(rounds) is not int or rounds <= 0:
        raise DomainError(
            "integration_precondition_failed", "Federated rounds must be a positive integer"
        )
    if type(local_epochs) is not int or local_epochs <= 0:
        raise DomainError(
            "integration_precondition_failed",
            "Federated local_epochs must be a positive integer",
        )
    name = value.get("name")
    if name is not None and (not isinstance(name, str) or not name.strip()):
        raise DomainError(
            "integration_precondition_failed",
            "Federated room name must be a non-empty string or null",
        )
    return {
        "name": name,
        "expected_clients": expected_clients,
        "rounds": rounds,
        "local_epochs": local_epochs,
        "strategy": {
            "name": strategy["name"],
            "parameters": strategy.get("parameters", {}),
        },
    }


def _initial_weights(checkpoint_info: Record | None) -> str | None:
    if checkpoint_info is None:
        return None
    files = checkpoint_info.get("files")
    weights = (
        next(
            (item for item in files if isinstance(item, dict) and item.get("role") == "weights"),
            None,
        )
        if isinstance(files, list)
        else None
    )
    if weights is None or not isinstance(weights.get("name"), str):
        raise DomainError(
            "integration_precondition_failed",
            "The bound checkpoint has no weights file",
        )
    target = (Path(str(checkpoint_info["directory"])) / weights["name"]).resolve()
    if target.is_symlink() or not target.is_file():
        raise DomainError(
            "integration_precondition_failed",
            "The bound checkpoint weights are unavailable",
        )
    return str(target)


def write_room_plan(
    directory: Path,
    settings: Record,
    checkpoint_info: Record | None,
) -> None:
    """Write ``federated.json`` v1 for one prepared room."""
    document = {
        "version": PLAN_VERSION,
        "name": settings.get("name"),
        "strategy": settings["strategy"],
        "rounds": settings["rounds"],
        "local_epochs": settings["local_epochs"],
        "expected_clients": settings["expected_clients"],
        "initial_weights": _initial_weights(checkpoint_info),
    }
    publish_file(
        directory / PLAN_NAME,
        json.dumps(document, ensure_ascii=False, allow_nan=False, indent=2).encode() + b"\n",
    )
