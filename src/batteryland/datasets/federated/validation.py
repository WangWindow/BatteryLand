"""Validation and content identity of federated split payloads."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Collection, Mapping
from typing import Any

from batteryland.common.errors import DomainError


def content_hash(payload: Mapping[str, Any]) -> str:
    """Return the SHA-256 of a canonical payload without the display name."""
    encoded = json.dumps(
        payload,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    ).encode()
    return hashlib.sha256(encoded).hexdigest()


def validate_payload(payload: Mapping[str, Any], known_files: Collection[str]) -> None:
    """Reject a client partition that is not a disjoint, known train partition."""
    known = set(known_files)
    dataset = payload.get("dataset")
    if not isinstance(dataset, str) or not dataset.strip():
        raise DomainError("invalid_input", "A federated split needs a dataset name")

    clients = payload.get("clients")
    if not isinstance(clients, list) or len(clients) < 2:
        raise DomainError("invalid_input", "A federated split needs at least two clients")

    names: set[str] = set()
    assigned: dict[str, str] = {}
    for client in clients:
        if not isinstance(client, Mapping):
            raise DomainError("invalid_input", "Every client must be an object")
        name = client.get("name")
        files = client.get("files")
        if not isinstance(name, str) or not name.strip():
            raise DomainError("invalid_input", "Every client needs a non-empty name")
        if name in names:
            raise DomainError(
                "invalid_input",
                "Client names must be unique",
                details={"client": name},
            )
        names.add(name)
        if not isinstance(files, list) or not files:
            raise DomainError(
                "invalid_input",
                "Every client needs at least one member",
                details={"client": name},
            )
        for file_name in files:
            if not isinstance(file_name, str) or not file_name:
                raise DomainError(
                    "invalid_input",
                    "Client members must be battery file names",
                    details={"client": name},
                )
            if file_name not in known:
                raise DomainError(
                    "invalid_input",
                    "A federated member is not a known battery file of the dataset",
                    details={"file_name": file_name, "client": name},
                )
            if file_name in assigned:
                raise DomainError(
                    "invalid_input",
                    "Every file must belong to exactly one client",
                    details={
                        "file_name": file_name,
                        "clients": [assigned[file_name], name],
                    },
                )
            assigned[file_name] = name

    held_out: set[str] = set()
    for partition in ("val", "test"):
        values = payload.get(partition)
        if not isinstance(values, list):
            raise DomainError("invalid_input", f"The {partition} partition must be a list")
        for file_name in values:
            if not isinstance(file_name, str) or not file_name:
                raise DomainError(
                    "invalid_input",
                    f"The {partition} partition must contain battery file names",
                )
            if file_name in assigned:
                raise DomainError(
                    "invalid_input",
                    "A federated client member cannot also be in val or test",
                    details={"file_name": file_name, "partition": partition},
                )
            held_out.add(file_name)

    outside = held_out - known
    if outside:
        raise DomainError(
            "invalid_input",
            "A val or test member is not a known battery file of the dataset",
            details={"file_names": sorted(outside)},
        )
