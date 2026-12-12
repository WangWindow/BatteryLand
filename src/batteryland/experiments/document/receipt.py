"""Bind provider validation to the exact bytes accepted by the data service."""

import hashlib
import hmac
import json
import re
from datetime import UTC, datetime
from typing import Any

from batteryland.common.errors import DomainError

RECEIPT_TTL_SECONDS = 3600


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _signature(claims: dict[str, Any], secret: str) -> str:
    content = json.dumps(claims, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hmac.new(secret.encode("utf-8"), content.encode("utf-8"), hashlib.sha256).hexdigest()


def issue_receipt(
    config_text: str,
    split_text: str,
    provider_commit: str,
    component_versions: list[str],
    secret: str,
    *,
    issued_at: datetime | None = None,
    execution_supported: bool = True,
    split_ref: dict[str, Any] | None = None,
    checkpoint_ref: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if not secret:
        raise ValueError("Validation signing secret must be configured")
    claims = {
        "schema_version": 1,
        "config_sha256": _digest(config_text),
        "split_sha256": _digest(split_text),
        "provider_commit": provider_commit,
        "component_versions": sorted(component_versions),
        "issued_at": int((issued_at or datetime.now(UTC)).timestamp()),
        "execution_supported": execution_supported,
        "split_ref": split_ref,
        "checkpoint_ref": checkpoint_ref,
    }
    return claims | {"signature": _signature(claims, secret)}


def _valid_split_ref(value: Any) -> bool:
    if value is None:
        return True
    if not isinstance(value, dict):
        return False
    if set(value) == {"id", "version"}:
        return isinstance(value.get("id"), str) and isinstance(value.get("version"), int)
    if set(value) == {"federated_id"}:
        return isinstance(value.get("federated_id"), str) and bool(value["federated_id"])
    if set(value) == {"federated"}:
        federated = value["federated"]
        if not isinstance(federated, dict) or set(federated) != {
            "base_split",
            "settings_sha256",
            "content_hash",
        }:
            return False
        base_split = federated["base_split"]
        if not isinstance(base_split, dict) or set(base_split) != {"id", "version"}:
            return False
        if not isinstance(base_split.get("id"), str) or not base_split["id"]:
            return False
        version = base_split.get("version")
        if type(version) is not int or version < 1:
            return False
        for key in ("settings_sha256", "content_hash"):
            digest = federated[key]
            if not isinstance(digest, str) or re.fullmatch(r"[0-9a-f]{64}", digest) is None:
                return False
        return True
    return False


def _valid_checkpoint_ref(value: Any) -> bool:
    if value is None:
        return True
    if not isinstance(value, dict) or set(value) != {
        "id",
        "weights_sha256",
        "label_scaler_sha256",
        "life_class_scaler_sha256",
    }:
        return False
    if not isinstance(value.get("id"), str) or not value["id"]:
        return False
    for key in ("weights_sha256", "label_scaler_sha256", "life_class_scaler_sha256"):
        item = value[key]
        if item is not None and (
            not isinstance(item, str) or re.fullmatch(r"[0-9a-f]{64}", item) is None
        ):
            return False
    return True


def verify_receipt(
    receipt: dict[str, Any],
    config_text: str,
    split_text: str,
    secret: str,
    *,
    now: datetime | None = None,
    max_age_seconds: int | None = RECEIPT_TTL_SECONDS,
    split_ref: dict[str, Any] | None = None,
    checkpoint_ref: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if not secret:
        raise DomainError("provider_unavailable", "Validation secret is not configured")
    claims = {key: value for key, value in receipt.items() if key != "signature"}
    signature = receipt.get("signature")
    expected_keys = {
        "schema_version",
        "config_sha256",
        "split_sha256",
        "provider_commit",
        "component_versions",
        "issued_at",
        "execution_supported",
        "split_ref",
        "checkpoint_ref",
    }
    if "checkpoint_ref" not in claims and checkpoint_ref is None:
        # Receipts issued before managed checkpoints stay valid for ordinary training.
        expected_keys.discard("checkpoint_ref")
    if (
        set(claims) != expected_keys
        or claims.get("schema_version") != 1
        or not isinstance(claims.get("issued_at"), int)
        or not isinstance(claims.get("provider_commit"), str)
        or not isinstance(claims.get("execution_supported"), bool)
        or claims.get("split_ref") != split_ref
        or not _valid_split_ref(claims.get("split_ref"))
        or not _valid_checkpoint_ref(claims.get("checkpoint_ref"))
        or claims.get("checkpoint_ref") != checkpoint_ref
        or not isinstance(claims.get("config_sha256"), str)
        or not isinstance(claims.get("split_sha256"), str)
        or not isinstance(claims.get("component_versions"), list)
        or not all(isinstance(item, str) for item in claims["component_versions"])
        or not isinstance(signature, str)
        or re.fullmatch(r"[0-9a-f]{64}", signature) is None
        or not hmac.compare_digest(signature, _signature(claims, secret))
        or not hmac.compare_digest(claims["config_sha256"], _digest(config_text))
        or not hmac.compare_digest(claims["split_sha256"], _digest(split_text))
    ):
        raise DomainError("invalid_input", "Validation receipt does not match the input")
    age = int((now or datetime.now(UTC)).timestamp()) - claims["issued_at"]
    if age < -60 or max_age_seconds is not None and age > max_age_seconds:
        raise DomainError("invalid_input", "Validation receipt has expired")
    return claims
