"""Write the federated split documents and ``federated.json`` for one run."""

import json
from pathlib import Path

from batteryland.common.atomic import publish_file
from batteryland.common.errors import DomainError
from batteryland.common.types import Record
from batteryland.providers.data_formats import ProviderDataFormats


def federated_parameters(config: Record) -> Record:
    task = config.get("task")
    params = task.get("params") if isinstance(task, dict) else None
    if not isinstance(params, dict):
        raise DomainError("invalid_input", "Federated training requires task.params")
    strategy = params.get("strategy")
    if (
        not isinstance(strategy, dict)
        or not isinstance(strategy.get("name"), str)
        or not strategy["name"].strip()
        or not isinstance(strategy.get("parameters", {}), dict)
    ):
        raise DomainError("invalid_input", "Federated strategy parameters are invalid")
    rounds = params.get("rounds")
    local_epochs = params.get("local_epochs")
    if type(rounds) is not int or rounds <= 0:
        raise DomainError("invalid_input", "Federated rounds must be a positive integer")
    if type(local_epochs) is not int or local_epochs <= 0:
        raise DomainError("invalid_input", "Federated local_epochs must be a positive integer")
    return {
        "strategy": {
            "name": strategy["name"],
            "parameters": strategy.get("parameters", {}),
        },
        "rounds": rounds,
        "local_epochs": local_epochs,
    }


def _split_document(document: Record, data_formats: ProviderDataFormats) -> bytes:
    content = json.dumps(document, ensure_ascii=False, allow_nan=False).encode()
    manifest = data_formats.read_split(content)
    return json.dumps(manifest.document(), ensure_ascii=False, allow_nan=False).encode()


def write_federated_inputs(
    directory: Path,
    info: Record,
    parameters: Record,
    checkpoint_info: Record | None,
    *,
    data_formats: ProviderDataFormats,
) -> None:
    """Write the client/shared split documents and ``federated.json`` v1."""
    payload = info.get("payload")
    clients = info.get("clients")
    if (
        not isinstance(payload, dict)
        or not isinstance(clients, list)
        or not clients
        or not isinstance(payload.get("val"), list)
        or not isinstance(payload.get("test"), list)
    ):
        raise DomainError("integration_precondition_failed", "Federated split payload is invalid")
    folder = directory / "federated"
    folder.mkdir(parents=True, exist_ok=True)
    if folder.is_symlink():
        raise DomainError("integration_precondition_failed", "Federated split folder is unsafe")
    dataset = payload.get("dataset")
    if not isinstance(dataset, str) or not dataset:
        raise DomainError("integration_precondition_failed", "Federated split dataset is invalid")
    val = payload["val"]
    test = payload["test"]
    clients_config = []
    for index, client in enumerate(clients, start=1):
        if not isinstance(client, dict) or not isinstance(client.get("name"), str):
            raise DomainError("integration_precondition_failed", "Federated client is invalid")
        document = {
            "dataset": dataset,
            "train": client.get("files"),
            "val": val,
            "test": test,
        }
        path = folder / f"client-{index:04d}.json"
        publish_file(path, _split_document(document, data_formats))
        clients_config.append({"name": client["name"], "split_file": str(path)})
    val_path = folder / "val.json"
    publish_file(
        val_path,
        _split_document({"dataset": dataset, "train": [], "val": val, "test": []}, data_formats),
    )
    test_path = folder / "test.json"
    publish_file(
        test_path,
        _split_document({"dataset": dataset, "train": [], "val": [], "test": test}, data_formats),
    )
    initial_weights: str | None = None
    if checkpoint_info is not None:
        files = checkpoint_info.get("files")
        weights = (
            next(
                (
                    item
                    for item in files
                    if isinstance(item, dict) and item.get("role") == "weights"
                ),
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
        initial_weights = str(target)
    document = {
        "version": 1,
        "strategy": parameters["strategy"],
        "rounds": parameters["rounds"],
        "local_epochs": parameters["local_epochs"],
        "clients": clients_config,
        "val": str(val_path),
        "test": str(test_path),
        "initial_weights": initial_weights,
        "selection": {
            "stage": "validation",
            "metric": "mape",
            "direction": "lowest",
        },
    }
    publish_file(
        directory / "federated.json",
        json.dumps(document, ensure_ascii=False, allow_nan=False, indent=2).encode() + b"\n",
    )
