"""Shared parsing and binding rules for experiment inputs.

Draft saving, validation and execution all accept the same optional YAML
envelope and test the same ordinary-versus-federated split reference, so the
guard, the parsed split text and the signed split reference live here once.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import TYPE_CHECKING

from batteryland.common.errors import DomainError
from batteryland.common.serialization import load_json
from batteryland.common.types import Record
from batteryland.experiments.document.yaml import (
    check_envelope,
    parse_document,
    requires_external_checkpoint,
)

if TYPE_CHECKING:
    from batteryland.datasets.federated.service import FederatedSplitService
    from batteryland.providers.records import TaskDescriptor


@dataclass(frozen=True)
class SplitReference:
    """Exactly one ordinary split version or one federated split."""

    split_id: str | None
    split_version: int | None
    federated_split_id: str | None

    def __post_init__(self) -> None:
        federated = self.federated_split_id is not None
        ordinary = self.split_id is not None or self.split_version is not None
        complete = self.split_id is not None and self.split_version is not None
        if (federated and ordinary) or (not federated and not complete):
            raise DomainError("invalid_input", "Bind exactly one ordinary or federated split")

    @property
    def federated(self) -> bool:
        return self.federated_split_id is not None

    @property
    def receipt_ref(self) -> Record:
        """The split reference embedded in a signed validation receipt."""
        if self.federated_split_id is not None:
            return {"federated_id": self.federated_split_id}
        assert self.split_id is not None and self.split_version is not None
        return {"id": self.split_id, "version": self.split_version}


def parse_split_text(split_text: str) -> Record:
    if len(split_text.encode("utf-8")) > 8 * 1024 * 1024:
        raise DomainError("invalid_input", "Split exceeds 8 MiB")
    split = load_json(split_text.encode("utf-8"))
    if set(split) != {"dataset", "train", "val", "test"}:
        raise DomainError("invalid_input", "Split must contain only dataset, train, val and test")
    if not isinstance(split.get("dataset"), str) or not split["dataset"].strip():
        raise DomainError("invalid_input", "Split requires dataset, train, val and test")
    groups: list[list[str]] = []
    for name in ("train", "val", "test"):
        value = split.get(name)
        if not isinstance(value, list) or any(
            not isinstance(item, str)
            or not item.strip()
            or item != item.strip()
            or "\x00" in item
            or "\\" in item
            or PurePosixPath(item).name != item
            or item in {".", ".."}
            for item in value
        ):
            raise DomainError("invalid_input", "Split requires dataset, train, val and test")
        groups.append(value)
    members = [item for group in groups for item in group]
    if len(members) != len(set(members)):
        raise DomainError("invalid_input", "Split members overlap or repeat")
    return split


def parse_bound_document(
    config_text: str,
    reference: SplitReference,
    *,
    name: str | None = None,
    checkpoint_id: str | None = None,
    task_kind: str | None = None,
    federated_base_split: Record | None = None,
) -> tuple[Record, Record | None]:
    """Parse the config and check its optional envelope against the bindings."""
    config, envelope = parse_document(config_text)
    check_envelope(
        envelope,
        name=name,
        split_id=reference.split_id,
        split_version=reference.split_version,
        federated_split_id=reference.federated_split_id,
        checkpoint_id=checkpoint_id,
        task_kind=task_kind,
        federated_base_split=federated_base_split,
    )
    return config, envelope


def ensure_checkpoint_supported(
    envelope: Record | None, checkpoint_id: str | None, task: TaskDescriptor
) -> None:
    """Reject an envelope checkpoint when the bound task cannot accept one."""
    if (
        envelope is not None
        and checkpoint_id is not None
        and not requires_external_checkpoint(task)
    ):
        raise DomainError("invalid_input", "Checkpoint binding is not supported for this task")


def federated_binding(
    federated_splits: FederatedSplitService | None, federated_split_id: str
) -> Record:
    if federated_splits is None:
        raise DomainError("unsupported_capability", "Federated split binding is not configured")
    return federated_splits.execution_binding(federated_split_id)
