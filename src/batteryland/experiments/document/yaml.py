"""Optional BatteryLand metadata embedded in a provider configuration document.

The YAML editor writes the experiment name and bindings next to the native
provider sections.  Everything below the top-level ``batteryland`` key belongs
to BatteryLand; the rest of the document is passed through untouched.
"""

from __future__ import annotations

import re

from batteryland.common.errors import DomainError
from batteryland.common.serialization import load_config
from batteryland.datasets.federated.declaration import parse_settings
from batteryland.db.contracts import Record

ENVELOPE_KEY = "batteryland"
_ENVELOPE_KEYS = frozenset({"name", "split", "federated", "federated_split", "checkpoint"})
_NAME_LIMIT = 200


def split_document(document: Record) -> tuple[Record, Record | None]:
    """Return the provider-native config and the optional experiment envelope."""
    if ENVELOPE_KEY not in document:
        return document, None
    raw = document[ENVELOPE_KEY]
    if not isinstance(raw, dict):
        raise DomainError("invalid_input", "batteryland must be a mapping")
    unknown = sorted(set(raw) - _ENVELOPE_KEYS)
    if unknown:
        raise DomainError("invalid_input", f"batteryland has unknown fields: {', '.join(unknown)}")
    name = raw.get("name")
    if not isinstance(name, str) or not name.strip() or len(name) > _NAME_LIMIT:
        raise DomainError(
            "invalid_input",
            "batteryland.name must be a non-empty string of at most 200 characters",
        )
    has_split = "split" in raw
    has_federated_split = "federated_split" in raw
    has_federated = "federated" in raw
    if not has_split and not has_federated_split:
        if has_federated:
            raise DomainError("invalid_input", "batteryland.federated requires batteryland.split")
        raise DomainError(
            "invalid_input", "batteryland requires exactly one of split or federated_split"
        )
    if has_split and has_federated_split:
        raise DomainError(
            "invalid_input", "batteryland requires exactly one of split or federated_split"
        )
    envelope: Record = {"name": name}
    if has_split:
        split = raw["split"]
        if not isinstance(split, dict) or set(split) != {"id", "version"}:
            raise DomainError("invalid_input", "batteryland.split must contain only id and version")
        split_id = split.get("id")
        version = split.get("version")
        if not isinstance(split_id, str) or not split_id.strip():
            raise DomainError("invalid_input", "batteryland.split.id must be a non-empty string")
        if type(version) is not int or version < 1:
            raise DomainError(
                "invalid_input", "batteryland.split.version must be a positive integer"
            )
        envelope["split"] = {"id": split_id, "version": version}
    else:
        federated_split = raw["federated_split"]
        if not isinstance(federated_split, str) or not federated_split.strip():
            raise DomainError(
                "invalid_input", "batteryland.federated_split must be a non-empty string"
            )
        envelope["federated_split"] = federated_split
    if has_federated:
        if not has_split:
            raise DomainError("invalid_input", "batteryland.federated requires batteryland.split")
        envelope["federated"] = parse_settings(raw["federated"])
    if "checkpoint" in raw:
        checkpoint = raw["checkpoint"]
        if not isinstance(checkpoint, str) or not checkpoint.strip():
            raise DomainError("invalid_input", "batteryland.checkpoint must be a non-empty string")
        envelope["checkpoint"] = checkpoint
    native = {key: value for key, value in document.items() if key != ENVELOPE_KEY}
    return native, envelope


def parse_document(config_text: str) -> tuple[Record, Record | None]:
    """Parse the document into the provider config and the optional envelope."""
    if len(config_text.encode("utf-8")) > 1024 * 1024:
        raise DomainError("invalid_input", "Configuration exceeds 1 MiB")
    document = load_config(config_text.encode("utf-8"))
    native, envelope = split_document(document)
    mate = native.get("mate")
    device = mate.get("device") if isinstance(mate, dict) else None
    if not isinstance(device, str) or re.fullmatch(r"auto|cuda:\d+", device) is None:
        raise DomainError("unsupported_device", "Only auto or explicit cuda:N is supported")
    return native, envelope


def check_envelope(
    envelope: Record | None,
    *,
    name: str | None,
    split_id: str | None,
    split_version: int | None,
    federated_split_id: str | None,
    checkpoint_id: str | None,
    task_kind: str | None = None,
    federated_base_split: Record | None = None,
) -> None:
    """Reject an envelope whose metadata differs from the submitted fields.

    ``federated_base_split`` is the resolved base split when the caller already
    holds a stored federated row (execution); otherwise the submitted ordinary
    split reference is the base.
    """
    if envelope is None:
        return
    if name is not None and envelope["name"] != name:
        raise DomainError("invalid_input", "batteryland.name must match the experiment name")
    if "federated" in envelope:
        _check_federated_envelope(
            envelope,
            task_kind=task_kind,
            split_id=split_id,
            split_version=split_version,
            federated_split_id=federated_split_id,
            federated_base_split=federated_base_split,
        )
    else:
        split = envelope.get("split")
        if split is not None:
            if (
                federated_split_id is not None
                or split_id != split["id"]
                or split_version != split["version"]
            ):
                raise DomainError("invalid_input", "batteryland.split must match the bound split")
        elif (
            split_id is not None
            or split_version is not None
            or federated_split_id != envelope["federated_split"]
        ):
            raise DomainError(
                "invalid_input", "batteryland.federated_split must match the bound split"
            )
    if envelope.get("checkpoint") != checkpoint_id:
        raise DomainError("invalid_input", "batteryland.checkpoint must match the bound checkpoint")


def _check_federated_envelope(
    envelope: Record,
    *,
    task_kind: str | None,
    split_id: str | None,
    split_version: int | None,
    federated_split_id: str | None,
    federated_base_split: Record | None,
) -> None:
    if task_kind != "federated":
        raise DomainError(
            "unsupported_capability",
            "Federated partition settings require the federated training task",
        )
    if "split" not in envelope:
        raise DomainError("invalid_input", "batteryland.federated requires batteryland.split")
    if federated_split_id is not None:
        raise DomainError(
            "invalid_input",
            "batteryland.federated cannot be combined with batteryland.federated_split",
        )
    if federated_base_split is not None:
        expected = {
            "id": federated_base_split.get("id"),
            "version": federated_base_split.get("version"),
        }
    elif split_id is not None and split_version is not None:
        expected = {"id": split_id, "version": split_version}
    else:
        raise DomainError("invalid_input", "batteryland.split must match the federated base split")
    if envelope["split"] != expected:
        raise DomainError("invalid_input", "batteryland.split must match the federated base split")


def requires_external_checkpoint(task: object) -> bool:
    """Whether a task may be bound to a checkpoint in the first place."""
    requires = getattr(task, "requires_checkpoint", False)
    kind = getattr(task, "kind", None)
    return bool(requires) or kind == "federated"
