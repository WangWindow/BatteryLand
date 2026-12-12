"""Resolve a provider split manifest against the indexed battery records."""

from __future__ import annotations

from collections.abc import Sequence

from batteryland.common.errors import DomainError
from batteryland.common.file_contracts import SourceFiles
from batteryland.datasets.splits.rules import PARTITIONS
from batteryland.db.contracts import Record, UnitOfWork
from batteryland.providers.data_formats import ProviderDataFormats


def read_manifest(formats: ProviderDataFormats | None, content: bytes) -> Record:
    if formats is None:
        raise DomainError(
            "provider_unavailable", "The training provider's split format is unavailable"
        )
    return formats.read_split(content).document()


def candidate_value(item: Record) -> Record:
    return {
        "battery_id": item["id"],
        "source_id": item["source_id"],
        "source_name": item["source_name"],
        "relative_key": item["relative_key"],
    }


def equivalent_candidate(files: SourceFiles | None, candidates: Sequence[Record]) -> Record | None:
    """Select a canonical copy only when every candidate has identical bytes.

    Candidates are ordered by source alias, relative key and identity, so the
    choice is stable across rescans instead of depending on display names.
    """
    fingerprint = getattr(files, "fingerprint", None)
    if fingerprint is None or len(candidates) < 2:
        return None
    digests = {
        fingerprint(candidate["root_alias"], candidate["relative_key"]) for candidate in candidates
    }
    if None in digests or len(digests) != 1:
        return None
    return candidates[0]


def resolve_manifest(
    unit: UnitOfWork,
    manifest: Record,
    member_bindings: Record | None = None,
    *,
    root_alias: str | None = None,
    files: SourceFiles | None = None,
) -> Record:
    bindings = member_bindings or {}
    filenames = list(dict.fromkeys(name for part in PARTITIONS for name in manifest[part]))
    unexpected_bindings = set(bindings) - set(filenames)
    if unexpected_bindings:
        raise DomainError(
            "invalid_input",
            "Import bindings contain file names that are not in the split",
            details={"file_names": sorted(unexpected_bindings)},
        )
    batteries = unit.resources.find_batteries_by_names(filenames)
    if root_alias is not None:
        batteries = [item for item in batteries if item["root_alias"] == root_alias]
    by_name: dict[str, list[Record]] = {name: [] for name in filenames}
    for battery in batteries:
        by_name[battery["file_name"]].append(battery)

    counts = {part: len(manifest[part]) for part in PARTITIONS}
    resolution: Record = {
        "matched": 0,
        "missing": 0,
        "ambiguous": 0,
        "duplicates": 0,
        "issues": [],
    }
    selected_by_name: dict[str, Record] = {}
    occurrences: dict[str, list[str]] = {}
    for partition in PARTITIONS:
        for filename in manifest[partition]:
            occurrences.setdefault(filename, []).append(partition)

    for filename, partitions in occurrences.items():
        candidates = by_name[filename]
        binding = bindings.get(filename)
        chosen = None
        if not candidates:
            resolution["missing"] += len(partitions)
            resolution["issues"].append(
                {"file_name": filename, "status": "missing", "candidates": []}
            )
            continue
        if binding is not None:
            chosen = next((item for item in candidates if item["id"] == binding), None)
            if chosen is None:
                raise DomainError(
                    "invalid_input",
                    "A selected import member is not a candidate for its file name",
                    details={"file_name": filename, "battery_id": binding},
                )
        elif len(candidates) == 1:
            chosen = candidates[0]
        else:
            chosen = equivalent_candidate(files, candidates)

        if chosen is None:
            resolution["ambiguous"] += len(partitions)
            resolution["issues"].append(
                {
                    "file_name": filename,
                    "status": "ambiguous",
                    "candidates": [candidate_value(item) for item in candidates],
                }
            )
            continue

        selected_by_name[filename] = chosen
        resolution["matched"] += len(partitions)

    selected_ids: set[str] = set()
    partitions_by_id = {part: [] for part in PARTITIONS}
    sources: dict[str, Record] = {}
    for partition in PARTITIONS:
        for filename in manifest[partition]:
            battery = selected_by_name.get(filename)
            if battery is None:
                continue
            if battery["id"] in selected_ids:
                resolution["duplicates"] += 1
                resolution["issues"].append(
                    {
                        "file_name": filename,
                        "status": "duplicate_member",
                        "candidates": [candidate_value(battery)],
                    }
                )
                continue
            selected_ids.add(battery["id"])
            partitions_by_id[partition].append(battery["id"])
            sources[battery["source_id"]] = {
                "source_id": battery["source_id"],
                "source_revision": battery["source_revision"],
                "include_all": False,
            }

    for partition in PARTITIONS:
        if counts[partition] == 0:
            resolution["issues"].append(
                {
                    "file_name": "",
                    "status": "empty_partition",
                    "partition": partition,
                    "candidates": [],
                }
            )

    total_members = sum(counts.values())
    ready = (
        resolution["missing"] == 0
        and resolution["ambiguous"] == 0
        and resolution["duplicates"] == 0
        and all(counts[part] > 0 for part in PARTITIONS)
        and resolution["matched"] == total_members
    )
    return {
        "name": manifest["dataset"].strip(),
        "counts": counts,
        "resolution": resolution,
        "execution_ready": ready,
        "partitions": partitions_by_id,
        "sources": list(sources.values()),
        "batteries": selected_by_name,
    }
