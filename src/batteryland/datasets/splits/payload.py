"""Build and present the payload stored for one split version."""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence

from batteryland.common.errors import DomainError
from batteryland.datasets.splits.rules import PARTITIONS, make_split
from batteryland.datasets.splits.statistics import summarize_dataset
from batteryland.db.contracts import Record, UnitOfWork


def provider_payload(manifest: Record, resolved: Record) -> Record:
    return {
        "dataset_name": resolved["name"],
        "logical_dataset_id": None,
        "sources": resolved["sources"],
        **resolved["partitions"],
        "method": "provider",
        "seed": None,
        "algorithm_version": "provider-manifest-v1",
        "parameters": {},
        "origin": "builtin",
        "execution_ready": resolved["execution_ready"],
        "counts": resolved["counts"],
        "resolution": resolved["resolution"],
        "provider_split": manifest,
    }


def readiness(counts: Record, resolution: Record) -> tuple[bool, Record]:
    issues = list(resolution.get("issues", []))
    for partition in PARTITIONS:
        if counts[partition] == 0 and not any(
            issue.get("status") == "empty_partition" and issue.get("partition") == partition
            for issue in issues
        ):
            issues.append({"file_name": "", "status": "empty_partition", "partition": partition})
    normalized = {
        "matched": resolution.get("matched", 0),
        "missing": resolution.get("missing", 0),
        "ambiguous": resolution.get("ambiguous", 0),
        "duplicates": resolution.get("duplicates", 0),
        "issues": issues,
    }
    ready = all(counts[partition] > 0 for partition in PARTITIONS) and not any(
        issue.get("status") in {"missing", "ambiguous", "duplicate_member", "empty_partition"}
        for issue in issues
    )
    return ready, normalized


def duplicate_name_issues(names: Sequence[str]) -> Sequence[Record]:
    counts = Counter(names)
    return [
        {"file_name": name, "status": "duplicate_member"}
        for name in sorted(name for name, count in counts.items() if count > 1)
    ]


def duplicate_name_resolution(unit: UnitOfWork, partitions: Record) -> Record:
    member_ids = [member for name in PARTITIONS for member in partitions[name]]
    names = [record["file_name"] for record in unit.resources.get_batteries(member_ids)]
    issues = duplicate_name_issues(names)
    return {
        "duplicates": sum(count - 1 for count in Counter(names).values() if count > 1),
        "issues": issues,
    }


def statistics(unit: UnitOfWork, payload: Record) -> Record:
    member_ids = [member for name in PARTITIONS for member in payload[name]]
    records = unit.resources.get_batteries(member_ids)
    metadata = {record["id"]: record["metadata"] for record in records}
    return summarize_dataset(
        {name: payload[name] for name in PARTITIONS},
        metadata,
    )


def build(unit: UnitOfWork, body: Record, *, allow_catalog_scan: bool = False) -> Record:
    catalog_state = unit.catalog.status()["state"]
    if catalog_state == "running" and not allow_catalog_scan:
        raise DomainError("conflict", "The asset catalog is syncing; retry after it finishes")
    enforce_availability = catalog_state == "ready"
    if body.get("logical_dataset_id"):
        logical_dataset = unit.logical_datasets.get(body["logical_dataset_id"])
        if logical_dataset["stale"]:
            raise DomainError("conflict", "A source changed since this logical dataset was saved")
        ids = list(unit.logical_datasets.battery_ids(body["logical_dataset_id"]))
        selected_records = unit.resources.get_batteries(ids)
        if len(selected_records) != len(ids) or any(
            item["availability"] != "available" for item in selected_records
        ):
            raise DomainError("conflict", "A logical dataset member is no longer available")
        records = {item["id"]: item for item in selected_records}
        source_snapshots = [
            {
                "source_id": source["source_id"],
                "source_revision": source["source_revision"],
                "include_all": False,
            }
            for source in logical_dataset["source_snapshot"]
        ]
        includes_whole_source = False
    else:
        ids = []
        records = {}
        source_snapshots = []
        includes_whole_source = False

    if not body.get("logical_dataset_id"):
        source_selections = body["source_selections"]
        source_ids = [selection["source_id"] for selection in source_selections]
        if len(source_ids) != len(set(source_ids)):
            raise DomainError("invalid_input", "A source can only be selected once")

        for selection in source_selections:
            source_id = selection["source_id"]
            source = unit.resources.get_source(source_id)
            if selection["expected_revision"] != source["revision"]:
                raise DomainError(
                    "conflict", "A data source revision changed; preview the split again"
                )

            include_all = selection.get("include_all", False)
            selected_ids = selection.get("battery_ids", [])
            excluded_ids = selection.get("excluded_battery_ids", [])
            if include_all:
                if selected_ids:
                    raise DomainError(
                        "invalid_input", "Whole-source selection cannot include explicit files"
                    )
                includes_whole_source = True
                source_batteries = (
                    unit.resources.list_available_source_batteries(source_id)
                    if enforce_availability
                    else unit.resources.list_source_batteries(source_id)
                )
                source_records = {record["id"]: record for record in source_batteries}
                if not set(excluded_ids).issubset(source_records):
                    raise DomainError(
                        "invalid_input", "Excluded files must belong to their selected source"
                    )
                selected_ids = [
                    identity for identity in source_records if identity not in excluded_ids
                ]
                records.update(
                    {
                        identity: record
                        for identity, record in source_records.items()
                        if identity not in excluded_ids
                    }
                )
            elif not selected_ids:
                if excluded_ids:
                    raise DomainError(
                        "invalid_input", "Excluded files require a whole-source selection"
                    )
                raise DomainError("invalid_input", "Each selected source needs selected files")
            else:
                if excluded_ids:
                    raise DomainError(
                        "invalid_input", "Excluded files require a whole-source selection"
                    )
                source_batteries = unit.resources.get_batteries(selected_ids)
                if len(source_batteries) != len(selected_ids):
                    raise DomainError("invalid_input", "Split references an unknown battery")
                if any(record["source_id"] != source_id for record in source_batteries):
                    raise DomainError(
                        "invalid_input", "Split members must belong to their selected source"
                    )
                if enforce_availability and any(
                    record["availability"] != "available" for record in source_batteries
                ):
                    raise DomainError("conflict", "A selected battery is no longer available")
                records.update({record["id"]: record for record in source_batteries})

            ids.extend(selected_ids)
            source_snapshots.append(
                {
                    "source_id": source_id,
                    "source_revision": source["revision"],
                    "include_all": include_all,
                }
            )

    if not ids:
        raise DomainError("invalid_input", "Select at least one battery for the split")
    if len(ids) != len(set(ids)):
        raise DomainError("invalid_input", "A battery can only be selected once")
    if includes_whole_source and body["method"] != "random":
        raise DomainError("invalid_input", "Whole-source selections must use random partitioning")
    parents = {record["parent_battery_id"] for record in records.values()} - {None} - records.keys()
    while parents:
        found = unit.resources.get_batteries(list(parents))
        if len(found) != len(parents):
            raise DomainError("invalid_input", "Battery parent reference is missing")
        records.update({record["id"]: record for record in found})
        parents = {record["parent_battery_id"] for record in found} - {None} - records.keys()
    families: dict[str, str] = {}
    for identity in ids:
        current = identity
        visited: set[str] = set()
        while records[current]["parent_battery_id"]:
            if current in visited:
                raise DomainError("invalid_input", "Battery parent relationship contains a cycle")
            visited.add(current)
            current = records[current]["parent_battery_id"]
        families[identity] = current
    partitions = make_split(
        ids,
        families,
        body["method"],
        body.get("partitions"),
        body.get("ratios"),
        body.get("seed"),
    )
    return {
        "dataset_name": body["name"],
        "logical_dataset_id": body.get("logical_dataset_id"),
        "sources": source_snapshots,
        **partitions,
        "method": body["method"],
        "seed": body.get("seed"),
        "algorithm_version": "shuffle-v1",
        "parameters": {"ratios": body.get("ratios")},
    }


def view(header: Record, version: int, payload: Record, statistics: Record | None = None) -> Record:
    is_head = version == header["revision"]
    return {key: value for key, value in header.items() if key != "head_document_id"} | {
        "name": payload["dataset_name"],
        "logical_dataset_id": payload.get("logical_dataset_id"),
        "head_version": header["revision"],
        "version": version,
        "origin": payload.get("origin", header.get("origin", "created")),
        "read_only": header.get("read_only", False),
        "execution_ready": (
            header.get("execution_ready", True) if is_head else payload.get("execution_ready", True)
        ),
        "resolution": (
            header.get("resolution", {})
            if is_head
            else payload.get("resolution", header.get("resolution", {}))
        ),
        "counts": payload.get("counts", {name: len(payload[name]) for name in PARTITIONS}),
        "merged_from": payload.get("merged_from"),
        "payload": payload,
        "statistics": statistics,
    }
