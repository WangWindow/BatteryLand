"""Optional BatteryLand metadata embedded in a provider configuration document.

The YAML editor writes the experiment name and bindings next to the native
provider sections.  Everything below the top-level ``batteryland`` key belongs
to BatteryLand; the rest of the document is passed through untouched.  Whether
``batteryland.split`` or ``batteryland.federated`` is legal depends on the task
kind, so that rule is checked after the provider resolves the task.
"""

from __future__ import annotations

import re

from batteryland.common.errors import DomainError
from batteryland.common.serialization import load_config
from batteryland.common.types import Record
from batteryland.experiments.training import federated as federated_rules

ENVELOPE_KEY = "batteryland"
_ENVELOPE_KEYS = frozenset({"name", "split", "federated", "checkpoint"})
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
    envelope: Record = {"name": name}
    if "split" in raw:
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
    if "federated" in raw:
        # Shape and task-kind checks belong to the federated rules, which report
        # limitation codes instead of rejecting the whole document here.
        envelope["federated"] = raw["federated"]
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


def check_checkpoint_envelope(envelope: Record | None, checkpoint_id: str | None) -> None:
    """Reject an envelope checkpoint that differs from the submitted binding."""
    if envelope is not None and envelope.get("checkpoint") != checkpoint_id:
        raise DomainError("invalid_input", "batteryland.checkpoint must match the bound checkpoint")


def check_envelope(
    config: Record,
    envelope: Record | None,
    *,
    name: str | None,
    split_id: str | None,
    split_version: int | None,
    checkpoint_id: str | None,
    task_kind: str | None,
) -> None:
    """Reject an envelope whose metadata differs from the submitted fields.

    A federated document requires the room settings and must not bind a split;
    every other task requires a matching ordinary split when an envelope exists.
    """
    if envelope is not None and name is not None and envelope["name"] != name:
        raise DomainError("invalid_input", "batteryland.name must match the experiment name")
    if task_kind == "federated":
        if split_id is not None or split_version is not None:
            raise DomainError("invalid_input", "A federated experiment does not bind a split")
        federated_rules.require_settings(config, envelope)
    elif envelope is not None:
        if "federated" in envelope:
            raise DomainError(
                "invalid_input",
                "batteryland.federated is only allowed on the federated training task",
            )
        split = envelope.get("split")
        if split is None:
            raise DomainError("invalid_input", "batteryland.split must match the bound split")
        if split != {"id": split_id, "version": split_version}:
            raise DomainError("invalid_input", "batteryland.split must match the bound split")
    check_checkpoint_envelope(envelope, checkpoint_id)


def requires_external_checkpoint(task: object) -> bool:
    """Whether a task may be bound to a checkpoint in the first place."""
    requires = getattr(task, "requires_checkpoint", False)
    kind = getattr(task, "kind", None)
    return bool(requires) or kind == "federated"
