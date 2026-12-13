"""Combine the partitions of several saved datasets without touching storage.

The owner's rule is that a battery assigned to more than one partition by the
merged sources belongs to ``train`` in the result.  A battery that keeps the
same partition in every source is counted once and is not a conflict.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import TypedDict

from batteryland.datasets.splits.rules import PARTITIONS

MERGE_SOURCE_LIMIT = 50


class MergeMember(TypedDict):
    id: str
    file_name: str
    source_id: str
    source_name: str


class MergeSourceDocument(TypedDict):
    id: str
    version: int
    name: str
    partitions: dict[str, list[MergeMember]]


class MergeConflictSource(TypedDict):
    id: str
    version: int
    name: str
    partition: str


class MergeConflict(TypedDict):
    battery_id: str
    file_name: str
    source_id: str
    source_name: str
    partitions: list[str]
    sources: list[MergeConflictSource]


class MergeResult(TypedDict):
    partitions: dict[str, list[str]]
    conflicts: list[MergeConflict]


def merge_sources(sources: Sequence[MergeSourceDocument]) -> MergeResult:
    """Merge ordered source partitions, moving split batteries into ``train``.

    Member order follows source order and, inside a source, partition order and
    the source's own member order.  A battery that appears in same-named
    partitions of several sources is emitted at its first occurrence.
    """
    occurrences: dict[str, list[tuple[MergeSourceDocument, str, MergeMember]]] = {}
    for source in sources:
        for partition in PARTITIONS:
            for member in source["partitions"].get(partition, []):
                occurrences.setdefault(member["id"], []).append((source, partition, member))

    targets: dict[str, str] = {}
    conflicts: list[MergeConflict] = []
    for battery_id, entries in occurrences.items():
        partitions = [
            name for name in PARTITIONS if any(partition == name for _, partition, _ in entries)
        ]
        if not partitions:
            continue
        target = "train" if len(partitions) > 1 else partitions[0]
        targets[battery_id] = target
        if len(partitions) > 1:
            first = entries[0][2]
            conflicts.append(
                {
                    "battery_id": battery_id,
                    "file_name": first["file_name"],
                    "source_id": first["source_id"],
                    "source_name": first["source_name"],
                    "partitions": partitions,
                    "sources": [
                        {
                            "id": source["id"],
                            "version": source["version"],
                            "name": source["name"],
                            "partition": partition,
                        }
                        for source, partition, _ in entries
                    ],
                }
            )

    merged: dict[str, list[str]] = {partition: [] for partition in PARTITIONS}
    emitted: set[str] = set()
    for source in sources:
        for partition in PARTITIONS:
            for member in source["partitions"].get(partition, []):
                identity = member["id"]
                if identity in emitted:
                    continue
                merged[targets[identity]].append(identity)
                emitted.add(identity)
    return {"partitions": merged, "conflicts": conflicts}
