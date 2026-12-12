"""Platform-owned declaration of a federated partition.

A federated experiment names its base split and the partition settings in the
YAML envelope.  This module owns the JSON Schema an editor renders, the strict
parsing and normalisation used by every server path, and the two content
identities: the settings digest and the full partition identity.
"""

from __future__ import annotations

import hashlib
import json
import math
from collections.abc import Mapping
from typing import Any

from batteryland.common.errors import DomainError
from batteryland.db.contracts import Record

FEDERATED_METHODS = ("random", "by_dataset", "by_dataset_ratio", "dirichlet")
MAX_SEED = 2**32
MAX_CLIENT_COUNT = 10_000
HASH_VERSION = 1


def settings_schema() -> dict[str, Any]:
    """Return the JSON Schema of ``batteryland.federated``."""
    return {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "title": "Federated partition settings",
        "description": ("How the platform partitions the base split's train members into clients."),
        "type": "object",
        "required": ["method", "seed"],
        "additionalProperties": False,
        "properties": {
            "method": {
                "type": "string",
                "enum": list(FEDERATED_METHODS),
                "description": "Partition algorithm.",
            },
            "client_count": {
                "type": ["integer", "null"],
                "minimum": 2,
                "maximum": MAX_CLIENT_COUNT,
                "description": (
                    "Number of clients. Required for random and dirichlet; for the "
                    "by-dataset methods the number of source datasets decides it."
                ),
            },
            "ratio": {
                "type": ["number", "null"],
                "minimum": 0,
                "maximum": 1,
                "description": "Share each dataset keeps for itself; only by_dataset_ratio.",
            },
            "alpha": {
                "type": ["number", "null"],
                "exclusiveMinimum": 0,
                "description": "Dirichlet concentration; only dirichlet.",
            },
            "seed": {
                "type": "integer",
                "minimum": 0,
                "maximum": MAX_SEED - 1,
                "description": "Explicit random seed. The platform never invents one.",
            },
        },
        "allOf": [
            {
                "if": {
                    "properties": {"method": {"enum": ["random", "dirichlet"]}},
                    "required": ["method"],
                },
                "then": {"required": ["client_count"]},
            },
            {
                "if": {
                    "properties": {"method": {"const": "by_dataset_ratio"}},
                    "required": ["method"],
                },
                "then": {"required": ["ratio"]},
            },
            {
                "if": {
                    "properties": {"method": {"const": "dirichlet"}},
                    "required": ["method"],
                },
                "then": {"required": ["alpha"]},
            },
        ],
    }


def parse_settings(value: object) -> Record:
    """Parse and normalise one ``batteryland.federated`` mapping.

    The result always contains the same five keys with canonical types:
    ``method`` (string), ``client_count`` (int or None), ``ratio`` (float or
    None), ``alpha`` (float or None) and ``seed`` (int).  No defaults are
    invented: a missing seed is invalid.
    """
    if not isinstance(value, Mapping):
        raise DomainError("invalid_input", "batteryland.federated must be a mapping")
    unknown = sorted(set(value) - {"method", "client_count", "ratio", "alpha", "seed"})
    if unknown:
        raise DomainError(
            "invalid_input",
            f"batteryland.federated has unknown fields: {', '.join(unknown)}",
        )
    method = value.get("method")
    if not isinstance(method, str) or method not in FEDERATED_METHODS:
        raise DomainError(
            "invalid_input",
            "batteryland.federated.method must be one of: " + ", ".join(FEDERATED_METHODS),
        )
    seed = value.get("seed")
    if type(seed) is not int or not 0 <= seed < MAX_SEED:
        raise DomainError(
            "invalid_input",
            "batteryland.federated.seed must be an integer between 0 and 2**32-1",
        )
    client_count = _optional_int(value.get("client_count"), "client_count")
    if client_count is not None and not 2 <= client_count <= MAX_CLIENT_COUNT:
        raise DomainError(
            "invalid_input",
            f"batteryland.federated.client_count must be between 2 and {MAX_CLIENT_COUNT}",
        )
    ratio = _optional_float(value.get("ratio"), "ratio")
    if ratio is not None and not 0 <= ratio <= 1:
        raise DomainError("invalid_input", "batteryland.federated.ratio must be between 0 and 1")
    alpha = _optional_float(value.get("alpha"), "alpha")
    if alpha is not None and alpha <= 0:
        raise DomainError("invalid_input", "batteryland.federated.alpha must be greater than 0")
    _check_method_parameters(method, client_count, ratio, alpha)
    return {
        "method": method,
        "client_count": client_count,
        "ratio": ratio,
        "alpha": alpha,
        "seed": seed,
    }


def canonical_settings(settings: Mapping[str, Any]) -> Record:
    """Return the stable settings mapping hashed and embedded in the receipt."""
    client_count = settings.get("client_count")
    ratio = settings.get("ratio")
    alpha = settings.get("alpha")
    return {
        "method": str(settings["method"]),
        "client_count": None if client_count is None else int(client_count),
        "ratio": None if ratio is None else float(ratio),
        "alpha": None if alpha is None else float(alpha),
        "seed": int(settings["seed"]),
    }


def settings_sha256(settings: Mapping[str, Any]) -> str:
    """Return the SHA-256 of canonical ``{v:1, method, client_count, ratio, alpha, seed}``."""
    value = {"v": HASH_VERSION, **canonical_settings(settings)}
    return _digest(value)


def content_hash(
    base_split: Mapping[str, Any],
    settings: Mapping[str, Any],
    payload: Mapping[str, Any],
) -> str:
    """Return the full partition identity.

    ``base_split`` carries exactly ``id`` and ``version``.  Hashing the base
    split and the normalised settings together with the payload keeps two
    identical-looking partitions from sharing a record when their provenance
    differs.
    """
    value = {
        "v": HASH_VERSION,
        "base_split": {
            "id": str(base_split["id"]),
            "version": int(base_split["version"]),
        },
        "settings": canonical_settings(settings),
        "payload": payload,
    }
    return _digest(value)


def receipt_ref(
    base_split: Mapping[str, Any],
    settings: Mapping[str, Any],
    payload: Mapping[str, Any],
) -> Record:
    """Return the third ``split_ref`` shape embedded in a validation receipt."""
    return {
        "federated": {
            "base_split": {
                "id": str(base_split["id"]),
                "version": int(base_split["version"]),
            },
            "settings_sha256": settings_sha256(settings),
            "content_hash": content_hash(base_split, settings, payload),
        }
    }


def _optional_int(value: object, name: str) -> int | None:
    if value is None:
        return None
    if type(value) is not int:
        raise DomainError(
            "invalid_input", f"batteryland.federated.{name} must be an integer or null"
        )
    return value


def _optional_float(value: object, name: str) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise DomainError("invalid_input", f"batteryland.federated.{name} must be a number or null")
    number = float(value)
    if not math.isfinite(number):
        raise DomainError("invalid_input", f"batteryland.federated.{name} must be finite")
    return number


def _check_method_parameters(
    method: str, client_count: int | None, ratio: float | None, alpha: float | None
) -> None:
    if method in {"random", "dirichlet"} and client_count is None:
        raise DomainError(
            "invalid_input",
            "batteryland.federated.client_count is required for random and dirichlet",
        )
    if method == "by_dataset_ratio":
        if ratio is None:
            raise DomainError(
                "invalid_input",
                "batteryland.federated.ratio is required for by_dataset_ratio",
            )
        if alpha is not None:
            raise DomainError(
                "invalid_input",
                "batteryland.federated.alpha is not used by by_dataset_ratio",
            )
    elif method == "dirichlet":
        if alpha is None:
            raise DomainError(
                "invalid_input",
                "batteryland.federated.alpha is required for dirichlet",
            )
        if ratio is not None:
            raise DomainError(
                "invalid_input",
                "batteryland.federated.ratio is not used by dirichlet",
            )
    elif ratio is not None or alpha is not None:
        raise DomainError(
            "invalid_input",
            f"batteryland.federated.{method} does not use ratio or alpha",
        )


def _digest(value: Mapping[str, Any]) -> str:
    encoded = json.dumps(
        value,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    ).encode()
    return hashlib.sha256(encoded).hexdigest()
