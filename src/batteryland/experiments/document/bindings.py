"""Shared parsing and binding rules for an ordinary experiment split.

Draft saving, validation and execution all accept the same optional YAML
envelope and bind the same ordinary split version, so the guard and the signed
split reference live here once.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import PurePosixPath

from batteryland.common.errors import DomainError
from batteryland.common.serialization import load_json
from batteryland.common.types import Record
from batteryland.experiments.document.yaml import requires_external_checkpoint
from batteryland.providers.records import TaskDescriptor


@dataclass(frozen=True)
class SplitReference:
    """One complete ordinary split version."""

    split_id: str | None
    split_version: int | None

    def __post_init__(self) -> None:
        if (
            not isinstance(self.split_id, str)
            or not self.split_id.strip()
            or type(self.split_version) is not int
            or self.split_version < 1
        ):
            raise DomainError("invalid_input", "Bind a split id and version together")

    @property
    def receipt_ref(self) -> Record:
        """The split reference embedded in a signed validation receipt."""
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
